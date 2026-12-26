// #89 UNIT: a lookup by pet name never returns an arbitrary one of several matching patients. findPatients returns
// every match up to MAX_PATIENT_MATCHES; the model view of an ambiguous lookup is a redacted candidate list; planIntake
// rejects an ambiguous row with a clear reason; a single match is unchanged. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_PATIENT_MATCHES, patientMatches } from "../lib/store.js";
import { findPatientForModel, patientViewIds } from "../lib/modelViews.js";
import { planIntake } from "../lib/intake.js";
import { createTempStore } from "./helpers/app.js";

const owner = (name) => ({ name, phone: "555-0100", email: "owner@example.test", address: "1 Test Lane" });
const maxAnn = { id: "p-0001", name: "Max", species: "dog", breed: "Beagle", owner: owner("Ann Synthetic") };
const maxBob = { id: "p-0002", name: "Max", species: "cat", breed: "Tabby", owner: owner("Bob Example") };
const maxAnnTwo = { id: "p-0003", name: "MAX", species: "rabbit", owner: owner("ann synthetic") };
const fern = { id: "p-0004", name: "Fern", species: "dog", breed: "Collie", owner: owner("Cy Sample") };

// A store double that answers the store's lookup contract from an array (findPatients is the new method).
function fakeStore(patients) {
  return {
    async findPatient({ id }) { return structuredClone(patients.find((p) => p.id === id) ?? null); },
    async findPatients(query) { return structuredClone(patients.filter((p) => patientMatches(p, query)).slice(0, MAX_PATIENT_MATCHES)); },
  };
}

const FORBIDDEN = /Synthetic|Example|555-0100|owner@example|Test Lane/;

test("#89 unit AC1/AC3.a: two Max patients give an ambiguous, redacted candidate list", async () => {
  const view = await findPatientForModel(fakeStore([maxAnn, maxBob, fern]), { name: "max" });
  assert.deepEqual(view, {
    ambiguous: true,
    candidates: [
      { id: "p-0001", species: "dog", breed: "Beagle", ownerFirstName: "Ann" },
      { id: "p-0002", species: "cat", breed: "Tabby", ownerFirstName: "Bob" },
    ],
  });
  assert.doesNotMatch(JSON.stringify(view), FORBIDDEN, "no owner surname, phone, email or address");
  assert.deepEqual(patientViewIds(view), ["p-0001", "p-0002"], "every candidate counts as disclosed");
});

test("#89 unit AC3.d: the same name and the same owner is ambiguous too", async () => {
  const view = await findPatientForModel(fakeStore([maxAnn, maxBob, maxAnnTwo]), { name: "Max", ownerName: "Ann Synthetic" });
  assert.equal(view.ambiguous, true);
  assert.deepEqual(view.candidates.map((c) => c.id), ["p-0001", "p-0003"]);
  assert.deepEqual(view.candidates[1], { id: "p-0003", species: "rabbit", ownerFirstName: "ann" }, "no breed on file: none shown");
});

test("#89 unit AC3.c: a single match is the redacted record, as before; no match is null", async () => {
  const store = fakeStore([maxAnn, maxBob, fern]);
  const one = await findPatientForModel(store, { name: "Max", ownerName: "Bob Example" });
  assert.equal(one.id, "p-0002");
  assert.equal(one.ambiguous, undefined);
  assert.deepEqual(one.owner, { name: "Bob Example" }, "contact details withheld, as other model views");
  assert.deepEqual(patientViewIds(one), ["p-0002"]);
  assert.equal(await findPatientForModel(store, { name: "Nobody" }), null);
  assert.deepEqual(patientViewIds(null), []);
  assert.equal((await findPatientForModel(store, { id: "p-0001" })).id, "p-0001", "an id lookup is unchanged");
});

test("#89 unit AC1: findPatients returns every match up to MAX_PATIENT_MATCHES", async (t) => {
  assert.equal(MAX_PATIENT_MATCHES, 10);
  const many = Array.from({ length: MAX_PATIENT_MATCHES + 2 }, (_, i) => ({
    id: `p-${String(i + 1).padStart(4, "0")}`, name: i % 2 ? "max" : "Max", species: "dog", owner: { name: `Owner${i} Synthetic` },
  }));
  const temp = await createTempStore({ patients: [...many, { ...fern, id: "p-9999" }] });
  t.after(() => temp.close());
  const found = await temp.store.findPatients({ name: "MAX" });
  assert.equal(found.length, MAX_PATIENT_MATCHES, "capped");
  assert.deepEqual(found.map((p) => p.id), many.slice(0, MAX_PATIENT_MATCHES).map((p) => p.id), "store order");
  assert.deepEqual((await temp.store.findPatients({ name: "Max", ownerName: "owner3 synthetic" })).map((p) => p.id), ["p-0004"]);
  assert.deepEqual(await temp.store.findPatients({ name: "Nobody" }), []);
  assert.deepEqual(await temp.store.findPatients({}), [], "no name, no matches");
  const view = await findPatientForModel(temp.store, { name: "max" });
  assert.equal(view.candidates.length, MAX_PATIENT_MATCHES, "the model view is capped too");
});

test("#89 unit AC2/AC3.b: planIntake rejects an ambiguous row with a clear reason; id rows and single matches are unaffected", async () => {
  const store = fakeStore([maxAnn, maxBob, maxAnnTwo, fern]);
  const plan = await planIntake(store, [
    { name: "Max", species: "dog", "owner.name": "Ann Synthetic", weightKg: "30" },
    { id: "p-0001", weightKg: "31" },
    { name: "Max", species: "cat", "owner.name": "Bob Example", breed: "Siamese" },
    { name: "Max", species: "dog" },
  ]);
  assert.deepEqual(plan.rejected, [{ row: 1, errors: ["matches 2 existing patients; add id"] }]);
  assert.deepEqual(plan.items.map(({ row, action, record }) => [row, action, record.id]), [
    [2, "updated", "p-0001"], [3, "updated", "p-0002"], [4, "created", undefined],
  ], "an id row and a single name+owner match plan as before; a row without an owner is a create (C2)");
});

test("#89 unit C3: at the cap, the reason says 'at least'", async () => {
  const many = Array.from({ length: MAX_PATIENT_MATCHES + 1 }, (_, i) => ({ id: `p-${i}`, name: "Max", species: "dog", owner: { name: "Ann Synthetic" } }));
  const plan = await planIntake(fakeStore(many), [{ name: "Max", species: "dog", "owner.name": "Ann Synthetic" }]);
  assert.deepEqual(plan.rejected, [{ row: 1, errors: [`matches at least ${MAX_PATIENT_MATCHES} existing patients; add id`] }]);
});
