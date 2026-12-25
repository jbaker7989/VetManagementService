// #131 INTEGRATION: store.revertChange and snapshot restore over a real authority (SQLite always; PostgreSQL 16
// too when VET_PG_TEST_URL is set). A revert or restore that would put a food-animal species back on a patient
// whose visits hold an extra-label entry without a withdrawal time is refused before the safety snapshot and
// again inside the write transaction, and changes nothing. Only #53's forcePrescription with a valid reason
// overrides it; the override commits one prescription.force_species event and a protected revision in the same
// recovery transaction. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { createBackups } from "../lib/backups.js";
import { createVeterinarianRoster } from "../lib/veterinarians.js";
import { PRESCRIPTION_FORCE_SPECIES_ACTION, PRESCRIPTION_FORCE_SPECIES_REVISION } from "../lib/speciesGuard.js";
import { PRESCRIPTION_FORCE_ACTION } from "../lib/prescriptionRetention.js";
import { TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { prescriptionStore } from "./helpers/retention.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const REASON = "Herd record restored on the vet's instruction after review";
export const EXTRA = Object.freeze({
  name: "Synthetic extra-label drug", dosage: "1 mg/kg", frequency: "daily", route: "oral", instructions: "",
  prescribedBy: "Dr. Synthetic Vet", extraLabel: true,
  extraLabelJustification: "Synthetic justification for a different indication.", extraLabelDeparture: ["indication"],
});
const ctx = (sessionId) => ({ source: "test", sessionId, actor: staff });

async function roster(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-species-roster-"));
  const file = path.join(dir, "veterinarians.json");
  await writeFile(file, JSON.stringify([{ id: "v1", name: "Dr. Synthetic Vet", staffId: "vet" }]));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return createVeterinarianRoster({ path: file });
}

// The recovery API exactly as scripts/restore.js builds it over the store.
// store.race (tests only) runs after whatever the backups run between the precheck and the write transaction,
// so a race can be injected while the real backup callbacks stay in place.
function withRecovery(store, dir) {
  const raced = (options = {}) => ({ ...options, beforeApply: async () => { await options.beforeApply?.(); await store.race?.(); } });
  const source = Object.assign(Object.create(store), {
    revertChange: (id, options) => store.revertChange(id, raced(options)),
    restoreState: (input, options) => store.restoreState(input, raced(options)),
  });
  store.recovery = createBackups({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json"), dir: path.join(dir, "backups"), store: source });
  return store;
}

async function sqliteFixture(t) {
  const temp = await prescriptionStore({ visits: [] });
  t.after(() => temp.close());
  return withRecovery(temp.store, path.dirname(temp.patientsPath));
}

async function postgresFixture(t) {
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const fixture = await postgresFactory(t);
  return withRecovery(createStore({
    patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"),
    authority: fixture.authority, veterinarians: await roster(t), clinicLocation: TEST_CLINIC_LOCATION,
  }), fixture.directory);
}

const revisions = (store) => store.backups.authority.read(async (tx) => (await tx.listRevisions())
  .map(({ revisionId, kind, entry }) => ({ revisionId, kind, entry })));
const snapshotCount = async (store) => (await store.recovery.listSnapshots()).length;
async function state(store) {
  return {
    patients: await store.listPatients(), visits: await store.listVisits(),
    events: (await store.listAuditEvents({ limit: 1000 })).map((e) => e.eventId), revisions: (await revisions(store)).length,
    snapshots: await snapshotCount(store),
  };
}
const forced = async (store) => (await store.listAuditEvents({ limit: 1000 })).filter((e) => e.action === PRESCRIPTION_FORCE_SPECIES_ACTION);

// A cattle patient corrected to dog, then a companion-animal extra-label entry (no withdrawal time) saved on its
// visit. Reverting the correction would put cattle back under that entry.
async function seed(store, { entry = EXTRA, visitsCount = 1 } = {}) {
  const { record: patient } = await store.mutatePatient({ name: "SyntheticHerd", species: "cattle", owner: { name: "Synthetic Owner" } }, ctx("p"));
  const visits = [];
  for (let i = 0; i < visitsCount; i += 1) {
    visits.push((await store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx(`v${i}`))).record);
  }
  await store.mutatePatient({ id: patient.id, species: "dog" }, ctx("correct"));
  for (const visit of visits) await store.mutateVisit({ id: visit.id, medications: [entry] }, ctx(`rx-${visit.id}`));
  const change = (await store.listChanges()).find((c) => c.type === "patient" && c.recordId === patient.id && c.before?.species === "cattle");
  assert.ok(change, "the cattle -> dog correction is a recorded change");
  return { patient, visits, change };
}

function scenarios(label, makeStore) {
  test(`#131 integration (${label}): revert of a species change is refused, unchanged, and only a reasoned override proceeds, audited once`, async (t) => {
    const store = await makeStore(t);
    const { patient, visits: [visit], change } = await seed(store);
    const before = await state(store);
    const revert = (options = {}) => store.recovery.revertChange(change.id, { actor: staff, ...options });

    for (const options of [{}, { force: true }]) {
      await assert.rejects(revert(options), (error) => error.code === "PRESCRIPTION_SPECIES" && error.status === 409 &&
        error.message.includes(`visit ${visit.id} `) && !error.message.includes(patient.id) && !/cattle|Synthetic/.test(error.message));
    }
    for (const reason of [undefined, "", "          ", "  too short  ", "x".repeat(501)]) {
      await assert.rejects(revert({ forcePrescription: { reason } }), { code: "PRESCRIPTION_FORCE_REASON_INVALID" });
    }
    assert.deepEqual(await state(store), before, "no record, event, revision or safety snapshot changed");

    // Exact boundary: 10 characters after trimming is accepted.
    const result = await revert({ forcePrescription: { reason: `   ${REASON}   ` } });
    assert.equal(typeof result, "string", "the safety snapshot id");
    assert.equal((await store.listPatients()).find((p) => p.id === patient.id).species, "cattle", "the revert applied exactly as proposed");
    const events = await store.listAuditEvents({ limit: 1000 });
    const override = await forced(store);
    assert.equal(override.length, 1, "exactly one prescription.force_species event");
    const revertEvent = events.find((e) => e.action === "patient.revert");
    assert.deepEqual([override[0].outcome, override[0].target, override[0].metadata, override[0].scope?.recordIds, override[0].causationId],
      ["success", { type: "change", id: change.id }, { count: 1, source: "recovery" }, [visit.id], revertEvent.eventId]);
    assert.ok(!JSON.stringify(override[0]).includes(REASON.slice(0, 12)), "the free-text reason never enters audit metadata");
    assert.ok(!events.some((e) => e.action === PRESCRIPTION_FORCE_ACTION), "nothing was removed, so no force_removed event");
    const all = await revisions(store);
    const kept = all.find((r) => r.kind === PRESCRIPTION_FORCE_SPECIES_REVISION);
    assert.equal(kept.revisionId, override[0].protectedRevisionRef);
    const saved = (await store.listVisits()).find((v) => v.id === visit.id).medications;
    assert.deepEqual([kept.entry.reason, kept.entry.target, kept.entry.visits], [REASON, { type: "change", id: change.id }, [{ visitId: visit.id, patientId: patient.id, entries: saved }]]);
    assert.equal(all.length, before.revisions + 2, "the revert revision and the override revision");

    // Repeating: refused as changed-since; with --force the species context no longer changes, so no second override.
    await assert.rejects(revert({ forcePrescription: { reason: REASON } }), /has changed since change/);
    await revert({ force: true });
    assert.equal((await forced(store)).length, 1, "idempotent: no second override event");
  });

  test(`#131 integration (${label}): snapshot restore re-checks species, refuses unchanged, and a reasoned override is audited once`, async (t) => {
    const store = await makeStore(t);
    const { patient, visits, change } = await seed(store, { visitsCount: 2 });
    // The bad state exists only through an audited override; a scheduled snapshot then captures it.
    await store.recovery.revertChange(change.id, { actor: staff, forcePrescription: { reason: REASON } });
    const bad = await store.snapshot("scheduled");
    assert.ok(bad);
    await store.mutatePatient({ id: patient.id, species: "dog" }, ctx("correct-again"));
    const before = await state(store);
    const overridesBefore = (await forced(store)).length;

    await assert.rejects(store.recovery.restoreSnapshot(bad), (error) => error.code === "PRESCRIPTION_SPECIES" &&
      error.message.startsWith(`Restoring snapshot ${bad} would leave visits ${visits[0].id}, ${visits[1].id} with`));
    await assert.rejects(store.recovery.restoreSnapshot(bad, { forcePrescription: { reason: " " } }), { code: "PRESCRIPTION_FORCE_REASON_INVALID" });
    await assert.rejects(store.recovery.restoreSnapshot("not-a-snapshot"), /Invalid snapshot id/);
    assert.deepEqual(await state(store), before, "nothing changed and no safety snapshot was taken");

    await store.recovery.restoreSnapshot(bad, { forcePrescription: { reason: "x".repeat(500) } });
    const override = (await forced(store)).slice(overridesBefore);
    assert.equal(override.length, 1);
    const restoreEvent = (await store.listAuditEvents({ limit: 1000 })).findLast((e) => e.action === "storage.restore");
    assert.deepEqual([override[0].target, override[0].metadata, override[0].scope?.recordIds, override[0].causationId],
      [{ type: "snapshot", id: bad }, { count: 2, source: "recovery" }, [visits[0].id, visits[1].id], restoreEvent.eventId]);
    const kept = (await revisions(store)).find((r) => r.revisionId === override[0].protectedRevisionRef);
    assert.deepEqual([kept.kind, kept.entry.reason, kept.entry.visits.map((v) => v.visitId)], [PRESCRIPTION_FORCE_SPECIES_REVISION, "x".repeat(500), visits.map((v) => v.id)]);

    // Repeating the forced restore changes no species context: no second override event.
    await store.recovery.restoreSnapshot(bad, { forcePrescription: { reason: REASON } });
    assert.equal((await forced(store)).length, overridesBefore + 1);
    // An unrelated valid restore (back to dog, which needs no withdrawal time) needs no flag and writes no override.
    const good = (await store.recovery.listSnapshots()).find((s) => s.trigger === "before-revert").id;
    await store.recovery.restoreSnapshot(good);
    assert.equal((await store.listPatients()).find((p) => p.id === patient.id).species, "dog");
    assert.equal((await forced(store)).length, overridesBefore + 1);
  });

  test(`#131 integration (${label}): valid outcomes proceed with no flag (non-food species, valid withdrawal time)`, async (t) => {
    const store = await makeStore(t);
    const { change } = await seed(store, { entry: { ...EXTRA, withdrawalTime: "Synthetic 28 day meat withdrawal" } });
    await store.recovery.revertChange(change.id, { actor: staff });
    const { record: cat } = await store.mutatePatient({ name: "SyntheticCat", species: "cat", owner: { name: "Synthetic Owner" } }, ctx("cat"));
    const { record: visit } = await store.mutateVisit({ patientId: cat.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("cv"));
    await store.mutatePatient({ id: cat.id, species: "dog" }, ctx("cat-dog"));
    await store.mutateVisit({ id: visit.id, medications: [EXTRA] }, ctx("crx"));
    const catChange = (await store.listChanges()).find((c) => c.type === "patient" && c.recordId === cat.id && c.before?.species === "cat");
    await store.recovery.revertChange(catChange.id, { actor: staff });
    assert.equal((await store.listPatients()).find((p) => p.id === cat.id).species, "cat");
    assert.deepEqual(await forced(store), []);
  });

  test(`#131 integration (${label}): a conflicting write between the precheck and the transaction is refused inside it`, async (t) => {
    const store = await makeStore(t);
    const { record: patient } = await store.mutatePatient({ name: "SyntheticRace", species: "cattle", owner: { name: "Synthetic Owner" } }, ctx("p"));
    const { record: visit } = await store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("v"));
    await store.mutatePatient({ id: patient.id, species: "dog" }, ctx("correct"));
    const change = (await store.listChanges()).find((c) => c.type === "patient" && c.recordId === patient.id && c.before?.species === "cattle");
    // Precheck passes (no extra-label entry yet); the entry lands while the safety snapshot is being taken.
    const land = () => store.mutateVisit({ id: visit.id, medications: [EXTRA] }, ctx("race"));
    await assert.rejects(store.revertChange(change.id, { actor: staff, beforeApply: land }), { code: "PRESCRIPTION_SPECIES" });
    assert.equal((await store.listPatients()).find((p) => p.id === patient.id).species, "dog", "the revert committed nothing");
    const actions = (await store.listAuditEvents({ limit: 1000 })).map((e) => e.action);
    assert.ok(!actions.includes("patient.revert") && !actions.includes(PRESCRIPTION_FORCE_SPECIES_ACTION));

    // The same race on a restore: the snapshot equals the current (overridden) state, so the precheck sees no
    // species change; a concurrent correction to dog lands before the write, which must then refuse.
    const seeded = await seed(store);
    await store.recovery.revertChange(seeded.change.id, { actor: staff, forcePrescription: { reason: REASON } });
    const snap = await store.readState();
    const correct = () => store.mutatePatient({ id: seeded.patient.id, species: "dog" }, ctx("race-correct"));
    await assert.rejects(store.restoreState({ snapshotId: "race-snapshot", ...snap }, { beforeApply: correct }), { code: "PRESCRIPTION_SPECIES" });
    assert.equal((await store.listPatients()).find((p) => p.id === seeded.patient.id).species, "dog", "the restore committed nothing");
    assert.ok(!(await store.listAuditEvents({ limit: 1000 })).some((e) => e.action === "storage.restore"));
  });

  // Review finding 2: the real safety snapshot (lib/backups.js) is published only with a successful recovery. A race
  // caught by the in-transaction guard leaves no snapshot, record, audit event or revision behind.
  test(`#131 integration (${label}): a race refused inside the transaction commits no safety snapshot (revert and restore)`, async (t) => {
    const store = await makeStore(t);
    const { record: patient } = await store.mutatePatient({ name: "SyntheticRace", species: "cattle", owner: { name: "Synthetic Owner" } }, ctx("p"));
    const { record: visit } = await store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, ctx("v"));
    await store.mutatePatient({ id: patient.id, species: "dog" }, ctx("correct"));
    const change = (await store.listChanges()).find((c) => c.type === "patient" && c.recordId === patient.id && c.before?.species === "cattle");
    let mid = null;
    const land = async () => { await store.mutateVisit({ id: visit.id, medications: [EXTRA] }, ctx("race")); mid = await state(store); };
    let start = await state(store);
    store.race = land;
    await assert.rejects(store.recovery.revertChange(change.id, { actor: staff }), { code: "PRESCRIPTION_SPECIES" });
    store.race = null;
    assert.ok(mid, "the race landed between the precheck and the transaction");
    assert.deepEqual(await state(store), { ...mid, snapshots: start.snapshots }, "revert: no safety snapshot, record, event or revision beyond the concurrent write");

    // Restore: the snapshot equals the current (overridden) state; a concurrent correction lands before the write.
    const seeded = await seed(store);
    await store.recovery.revertChange(seeded.change.id, { actor: staff, forcePrescription: { reason: REASON } });
    const bad = await store.snapshot("scheduled");
    const correct = async () => { await store.mutatePatient({ id: seeded.patient.id, species: "dog" }, ctx("race-correct")); mid = await state(store); };
    mid = null;
    start = await state(store);
    store.race = correct;
    await assert.rejects(store.recovery.restoreSnapshot(bad), { code: "PRESCRIPTION_SPECIES" });
    store.race = null;
    assert.ok(mid);
    assert.deepEqual(await state(store), { ...mid, snapshots: start.snapshots }, "restore: no safety snapshot, record, event or revision beyond the concurrent write");

    // A successful operation still publishes the safety snapshot, holding exactly the pre-operation state.
    const pre = await store.readState();
    const safety = await store.recovery.restoreSnapshot(bad, { forcePrescription: { reason: REASON } });
    const saved = await store.recovery.readSnapshot(safety);
    assert.deepEqual([saved.trigger, saved.patients, saved.visits], ["before-restore", pre.patients, pre.visits]);
    assert.equal((await store.recovery.listSnapshots()).length, start.snapshots + 1);
    const preRevert = await store.readState();
    const fix = (await store.listChanges()).findLast((c) => c.type === "patient" && c.recordId === seeded.patient.id && c.revertOf);
    const revertSafety = await store.recovery.revertChange(fix.id, { actor: staff, force: true });
    const savedRevert = await store.recovery.readSnapshot(revertSafety);
    assert.deepEqual([savedRevert.trigger, savedRevert.patients, savedRevert.visits], ["before-revert", preRevert.patients, preRevert.visits]);
  });

  test(`#131 integration (${label}): a malformed or corrupt snapshot is refused before the species guard and changes nothing`, async (t) => {
    const store = await makeStore(t);
    await seed(store);
    const before = await state(store);
    const current = await store.readState();
    await assert.rejects(store.restoreState({ snapshotId: "bad-shape", patients: current.patients, visits: [{ id: 7 }] }), /Invalid visit record/);
    await assert.rejects(store.restoreState({ snapshotId: "dup", patients: [...current.patients, current.patients[0]], visits: current.visits }), /Invalid patients collection/);
    await assert.rejects(store.restoreState({ snapshotId: "other-clinic", ...current, clinicId: "another-clinic" }), { code: "RECOVERY_CLINIC_MISMATCH" });
    assert.deepEqual(await state(store), before);
  });
}

scenarios("SQLite", sqliteFixture);
if (process.env.VET_PG_TEST_URL) scenarios("PostgreSQL", postgresFixture);
else test("#131 integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
