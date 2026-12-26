// #88 UNIT: the bulk upload plan shows a buildDiff before/after per row with high-risk fields flagged (AC1), refuses
// deceased-status changes and skips unticked high-risk rows (AC2), and re-plans every row at confirm so nothing is
// saved that staff did not see, rejecting duplicate rows in one file (AC3). The store here is an in-memory fake with
// the findPatient rule; the real store and both adapters are in bulk-upload-diff-integration. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { BULK_HIGH_RISK_FIELDS, CHANGED_SINCE_PREVIEW, DECEASED_REFUSAL, FORMULA_NOTE, commitIntake, planIntake, previewIntake } from "../lib/intake.js";
import { ProposalConflictError, patientMatches } from "../lib/store.js";

const UPDATED_AT = "2026-01-01T00:00:00.000Z";
const biscuit = () => ({
  id: "p-0001", name: "Biscuit", species: "dog", breed: "mixed/unknown", sex: "male", neutered: true, weightKg: 20,
  isActive: true, deathDate: null, updatedAt: UPDATED_AT,
  owner: { name: "Sam Synthetic", phone: "555-0100", email: "sam@example.test", address: "1 Test Lane" },
});

function fakeStore(patients = [biscuit()]) {
  const writes = [];
  const store = {
    patients, writes,
    async findPatient({ id, name, ownerName }) {
      if (id) return structuredClone(patients.find((p) => p.id === id) ?? null);
      return structuredClone(patients.find((p) => patientMatches(p, { name, ownerName })) ?? null);
    },
    async upsertPatient(record, context) {
      writes.push({ record, context });
      if (record.id) {
        const existing = patients.find((p) => p.id === record.id);
        Object.assign(existing, { ...record, owner: { ...existing.owner, ...record.owner }, updatedAt: new Date().toISOString() });
        return existing;
      }
      const created = { ...record, id: `p-${String(patients.length + 1).padStart(4, "0")}`, isActive: true, deathDate: null };
      patients.push(created);
      return created;
    },
  };
  return store;
}

const quiet = { log: () => {} };
const fieldOf = (changes, field) => changes.find((c) => c.field === field);

test("#88 AC1 unit: an update row previews a buildDiff before/after with the bulk high-risk fields flagged", async () => {
  const plan = await planIntake(fakeStore(), [{ id: "p-0001", weightKg: "22", neutered: "false", "owner.phone": "555-0199", "owner.email": "sam@example.test" }]);
  const [patient] = previewIntake(plan).patients;
  assert.equal(patient.row, 1);
  assert.equal(patient.action, "updated");
  assert.equal(patient.highRisk, true);
  assert.deepEqual(fieldOf(patient.changes, "weightKg"), { field: "weightKg", before: 20, after: 22, appended: false, highRisk: true });
  assert.deepEqual(fieldOf(patient.changes, "owner.phone"), { field: "owner.phone", before: "555-0100", after: "555-0199", appended: false, highRisk: true });
  assert.equal(fieldOf(patient.changes, "neutered").highRisk, false, "a low-risk field is shown but not flagged");
  assert.equal(fieldOf(patient.changes, "owner.email"), undefined, "an unchanged field is not a change");
  assert.deepEqual(BULK_HIGH_RISK_FIELDS, ["isActive", "deathDate", "weightKg", "owner.phone", "owner.email", "owner.address"]);
});

test("#88 AC1 unit: a re-confirmed weight and a new patient's fields are shown but not high-risk", async () => {
  const plan = await planIntake(fakeStore(), [{ id: "p-0001", weightKg: "20" }, { name: "Rex", species: "dog", weightKg: "14", "owner.name": "Ann Synthetic", "owner.phone": "555-0111" }]);
  const [reweigh, created] = previewIntake(plan).patients;
  assert.equal(reweigh.highRisk, false);
  assert.deepEqual(fieldOf(reweigh.changes, "weightKg").notes, ["weight re-confirmed"]);
  assert.equal(created.action, "created");
  assert.equal(created.highRisk, false);
  assert.deepEqual(fieldOf(created.changes, "weightKg"), { field: "weightKg", before: null, after: 14, appended: false, highRisk: false });
});

test("#88 AC1/AC2 unit: marking deceased shows isActive as high-risk and is refused; reviving and creating deceased are refused too", async () => {
  const deceased = { ...biscuit(), id: "p-0002", name: "Moss", isActive: false, deathDate: "2025-06-01T00:00:00.000Z" };
  const plan = await planIntake(fakeStore([biscuit(), deceased]), [
    { id: "p-0001", isActive: "false" },
    { id: "p-0002", isActive: "true" },
    { name: "Pip", species: "cat", isActive: "false" },
  ]);
  assert.deepEqual(plan.items, []);
  assert.deepEqual(plan.rejected.map(({ row, errors }) => [row, errors]), [1, 2, 3].map((row) => [row, [DECEASED_REFUSAL]]));
  const deathDate = await planIntake(fakeStore(), [{ id: "p-0001", deathDate: "2026-02-01" }, { id: "p-0001-unknown", isActive: "true" }]);
  assert.deepEqual(deathDate.rejected[0].errors, [DECEASED_REFUSAL], "a death date alone is a status change");
  const unchanged = await planIntake(fakeStore(), [{ id: "p-0001", isActive: "true", breed: "collie" }]);
  assert.equal(unchanged.items.length, 1, "restating an active patient as active is not a status change");
  assert.equal(DECEASED_REFUSAL, "Mark a patient deceased from the patient's record");
  const [markDead] = previewIntake(plan).rejected;
  assert.deepEqual(fieldOf(markDead.changes, "isActive"), { field: "isActive", before: true, after: false, appended: false, highRisk: true });
});

test("#88 AC3 unit: two or more rows for the same patient in one file are all rejected, naming the rows", async () => {
  const plan = await planIntake(fakeStore(), [
    { name: "Rex", species: "dog", "owner.name": "Ann Synthetic" },
    { id: "p-0001", weightKg: "21" },
    { name: "rex", species: "dog", "owner.name": "ann synthetic", breed: "collie" },
    { name: "Biscuit", species: "dog", "owner.name": "Sam Synthetic" },
    { name: "Pip", species: "cat", "owner.name": "Ann Synthetic" },
  ]);
  assert.deepEqual(plan.items.map(({ row }) => row), [5]);
  const byRow = Object.fromEntries(plan.rejected.map(({ row, errors }) => [row, errors.join(" ")]));
  assert.match(byRow[1], /rows 1, 3/);
  assert.match(byRow[3], /rows 1, 3/);
  assert.match(byRow[2], /rows 2, 4/);
  assert.match(byRow[4], /rows 2, 4/);
});

test("#88 AC2 unit: an unticked high-risk row is skipped with field names only; ticked, it saves", async () => {
  const store = fakeStore();
  const plan = await planIntake(store, [{ id: "p-0001", weightKg: "25", "owner.address": "9 Synthetic Road" }, { name: "Rex", species: "dog" }]);
  const skipped = await commitIntake(store, plan, { source: "upload-confirm" }, quiet);
  assert.deepEqual(skipped.skipped, [{ row: 1, name: "Biscuit", fields: ["weightKg", "owner.address"] }]);
  assert.equal(skipped.created, 1);
  assert.equal(skipped.updated, 0);
  assert.equal(store.patients[0].weightKg, 20, "nothing was saved for the skipped row");
  assert.doesNotMatch(JSON.stringify(skipped.skipped), /25|Synthetic Road/);

  const fresh = fakeStore();
  const ticked = await commitIntake(fresh, await planIntake(fresh, [{ id: "p-0001", weightKg: "25" }]), { source: "upload-confirm" }, { ...quiet, checkedRows: [1] });
  assert.equal(ticked.updated, 1);
  assert.deepEqual(ticked.skipped, []);
  assert.equal(fresh.patients[0].weightKg, 25);
});

test("#88 AC3 unit: confirm re-plans; a row whose record changed since preview is rejected and nothing is written", async () => {
  const store = fakeStore();
  const plan = await planIntake(store, [{ id: "p-0001", breed: "collie" }]);
  store.patients[0].breed = "beagle"; // another edit between preview and confirm
  const summary = await commitIntake(store, plan, { source: "upload-confirm" }, quiet);
  assert.equal(summary.updated, 0);
  assert.deepEqual(summary.rejected, [{ row: 1, errors: [CHANGED_SINCE_PREVIEW] }]);
  assert.deepEqual(store.writes, []);
});

test("#88 AC3 unit: an update is written with the re-planned record version; a create with an owner carries the match", async () => {
  const store = fakeStore();
  const plan = await planIntake(store, [{ id: "p-0001", breed: "collie" }, { name: "Rex", species: "dog", "owner.name": "Ann Synthetic" }, { name: "Pip", species: "cat" }]);
  await commitIntake(store, plan, { source: "upload-confirm", requestId: "req-1" }, quiet);
  assert.deepEqual(store.writes.map(({ context }) => context.baseVersion), [
    { collection: "patients", id: "p-0001", updatedAt: UPDATED_AT },
    { collection: "patients", id: null, match: { name: "Rex", ownerName: "Ann Synthetic" } },
    { collection: "patients", id: null },
  ]);
});

test("#88 AC3 unit: a create whose patient now exists becomes an update only if staff saw every change", async () => {
  const same = fakeStore([]);
  const plan = await planIntake(same, [{ name: "Rex", species: "dog", "owner.name": "Ann Synthetic" }]);
  same.patients.push({ id: "p-0009", name: "Rex", species: "dog", isActive: true, deathDate: null, owner: { name: "Ann Synthetic" }, updatedAt: UPDATED_AT });
  const summary = await commitIntake(same, plan, { source: "upload-confirm" }, quiet);
  assert.equal(summary.created, 0);
  assert.equal(summary.updated, 1);
  assert.equal(same.patients.length, 1, "never a duplicate");

  const differs = fakeStore([]);
  const weighed = await planIntake(differs, [{ name: "Rex", species: "dog", weightKg: "14", "owner.name": "Ann Synthetic" }]);
  differs.patients.push({ id: "p-0009", name: "Rex", species: "dog", weightKg: 12, isActive: true, deathDate: null, owner: { name: "Ann Synthetic" }, updatedAt: UPDATED_AT });
  const rejected = await commitIntake(differs, weighed, { source: "upload-confirm" }, quiet);
  assert.deepEqual(rejected.rejected, [{ row: 1, errors: [CHANGED_SINCE_PREVIEW] }]);
  assert.equal(differs.patients.length, 1);
  assert.equal(differs.patients[0].weightKg, 12);
});

test("#88 AC3 unit: an in-transaction conflict re-plans the row, and a persistent conflict rejects it", async () => {
  const store = fakeStore([]);
  const plan = await planIntake(store, [{ name: "Rex", species: "dog", "owner.name": "Ann Synthetic" }]);
  const real = store.upsertPatient;
  let raced = false;
  store.upsertPatient = async (record, context) => {
    if (!raced) { // a concurrent create lands after the re-plan read; the store refuses the stale create in its transaction
      raced = true;
      store.patients.push({ id: "p-0009", name: "Rex", species: "dog", isActive: true, deathDate: null, owner: { name: "Ann Synthetic" }, updatedAt: UPDATED_AT });
      throw new ProposalConflictError();
    }
    return real(record, context);
  };
  const summary = await commitIntake(store, plan, { source: "upload-confirm" }, quiet);
  assert.equal(summary.updated, 1);
  assert.equal(store.patients.length, 1);

  const stuck = fakeStore();
  stuck.upsertPatient = async () => { throw new ProposalConflictError(); };
  const stuckSummary = await commitIntake(stuck, await planIntake(stuck, [{ id: "p-0001", breed: "collie" }]), { source: "upload-confirm" }, quiet);
  assert.deepEqual(stuckSummary.rejected, [{ row: 1, errors: [CHANGED_SINCE_PREVIEW] }]);
});

test("#88 AC1 unit: a value that starts like a spreadsheet formula is marked for staff and kept exactly as uploaded", async () => {
  const plan = await planIntake(fakeStore([]), [{ name: "Miso", species: "cat", distinguishingCharacteristics: '=HYPERLINK("https://evil.example")', breed: "@tabby", "owner.name": "+Ari", "owner.phone": "-1", environment: "indoor = calm" }]);
  const { changes } = previewIntake(plan).patients[0];
  const marked = changes.filter((c) => c.notes?.includes(FORMULA_NOTE)).map((c) => c.field).sort();
  assert.deepEqual(marked, ["breed", "distinguishingCharacteristics", "owner.name", "owner.phone"]);
  assert.equal(fieldOf(changes, "distinguishingCharacteristics").after, '=HYPERLINK("https://evil.example")', "the value is not changed");
  assert.equal(plan.items[0].record.distinguishingCharacteristics, '=HYPERLINK("https://evil.example")');
  assert.equal(fieldOf(changes, "environment").notes, undefined, "an = later in the text is not a formula start");
  assert.equal(FORMULA_NOTE, "looks like a spreadsheet formula");
});

test("#88 AC3 unit: patientMatches is the findPatient rule (case-insensitive pet name; owner only when given)", () => {
  const patient = { name: "Rex", owner: { name: "Ann Synthetic" } };
  assert.equal(patientMatches(patient, { name: "rex", ownerName: "ANN SYNTHETIC" }), true);
  assert.equal(patientMatches(patient, { name: "Rex", ownerName: "Someone Else" }), false);
  assert.equal(patientMatches(patient, { name: "Rex" }), true);
  assert.equal(patientMatches({ name: 7 }, { name: "7" }), false);
});
