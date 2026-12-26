// #89 INTEGRATION: on the real store (SQLite always; PostgreSQL 16 when VET_PG_TEST_URL is set), the agent's real
// find_patient tool returns an ambiguous candidate list when several patients share the name, planIntake rejects the
// ambiguous upload row, and the single-record lookups (findPatient and findVersion's name path, which the upload
// confirm uses) refuse ambiguity instead of picking one, so no path can overwrite the wrong record. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { AmbiguousPatientError, createStore } from "../lib/store.js";
import { commitIntake, planIntake } from "../lib/intake.js";
import { createVetTools } from "../lib/tools.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";

const staff = Object.freeze({ type: "staff", id: "staff-89", clinicId: "north", role: "veterinarian" });
const ctx = (requestId) => ({ source: "upload-confirm", sessionId: "s-89", actor: staff, requestId });
const quiet = { log: () => {} };
const contact = { phone: "555-0100", email: "owner@example.test", address: "1 Test Lane" };
const maxAnn = { name: "Max", species: "dog", breed: "Beagle", owner: { name: "Ann Synthetic", ...contact } };
const maxBob = { name: "Max", species: "cat", breed: "Tabby", owner: { name: "Bob Example", ...contact } };
const maxAnnTwo = { name: "max", species: "rabbit", breed: "Lop", owner: { name: "Ann Synthetic", ...contact } };
const AMBIGUOUS = "matches 2 existing patients; add id";

async function sqliteStore(t) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  return temp.store;
}

async function postgresStore(t) {
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const fixture = await postgresFactory(t);
  return createStore({
    patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"),
    authority: fixture.authority, clinicLocation: TEST_CLINIC_LOCATION,
  });
}

async function seed(store, ...patients) {
  const saved = [];
  for (const [i, patient] of patients.entries()) saved.push(await store.upsertPatient(patient, ctx(`seed-${i}`)));
  return saved;
}

// The chat session's real find_patient tool, untraced; the data block's JSON line is what the model reads.
async function findPatientTool(store, args) {
  const tool = createVetTools(store, async () => ({ approved: false, reason: "not used" }), "chat").find((t) => t.name === "find_patient");
  const { content: [{ text }] } = await tool.execute("call-89", args);
  return JSON.parse(text.split("\n")[2]);
}

const isAmbiguous = (count) => (error) => error instanceof AmbiguousPatientError && error.code === "PATIENT_AMBIGUOUS" &&
  error.status === 409 && error.count === count && !/Max|Ann|Bob/.test(error.message);

function scenarios(label, makeStore) {
  test(`#89 integration (${label}) AC1/AC3.a/AC3.c: find_patient returns ambiguous candidates for two Max patients; one match is the record`, async (t) => {
    const store = await makeStore(t);
    const [ann, bob] = await seed(store, maxAnn, maxBob);
    const view = await findPatientTool(store, { name: "MAX" });
    assert.deepEqual(view, { ambiguous: true, candidates: [
      { id: ann.id, species: "dog", breed: "Beagle", ownerFirstName: "Ann" },
      { id: bob.id, species: "cat", breed: "Tabby", ownerFirstName: "Bob" },
    ] });
    assert.doesNotMatch(JSON.stringify(view), /Synthetic|Example|555-0100|owner@example|Test Lane/);
    const single = await findPatientTool(store, { name: "max", ownerName: "bob example" });
    assert.equal(single.id, bob.id);
    assert.deepEqual(single.owner, { name: "Bob Example" });
    assert.equal((await findPatientTool(store, { id: ann.id })).id, ann.id, "an id lookup is unchanged");
  });

  test(`#89 integration (${label}) AC3.d/AC2.b: same name and owner is ambiguous; findPatient and findVersion refuse instead of picking`, async (t) => {
    const store = await makeStore(t);
    const [ann, , annTwo] = await seed(store, maxAnn, maxBob, maxAnnTwo);
    const view = await findPatientTool(store, { name: "Max", ownerName: "Ann Synthetic" });
    assert.deepEqual(view.candidates.map((c) => c.id), [ann.id, annTwo.id]);
    assert.deepEqual((await store.findPatients({ name: "max", ownerName: "ANN SYNTHETIC" })).map((p) => p.id), [ann.id, annTwo.id]);

    await assert.rejects(store.findPatient({ name: "Max", ownerName: "Ann Synthetic" }), isAmbiguous(2));
    await assert.rejects(store.findPatient({ name: "Max" }), isAmbiguous(3));
    await assert.rejects(store.findVersion("patients", { name: "Max", ownerName: "Ann Synthetic" }), isAmbiguous(2));
    await assert.rejects(store.findVersion("patients", { name: "max" }), isAmbiguous(3));

    const bob = await store.findVersion("patients", { name: "Max", ownerName: "Bob Example" });
    assert.equal(bob.record.species, "cat", "a single name match still resolves");
    assert.ok(Number.isSafeInteger(bob.revisionSeq));
    assert.equal((await store.findPatient({ name: "Max", ownerName: "Bob Example" })).species, "cat");
    assert.equal(await store.findVersion("patients", { name: "Nobody" }), null);
    assert.equal((await store.findVersion("patients", { id: ann.id })).record.id, ann.id, "id lookups are unaffected");
  });

  test(`#89 integration (${label}) AC2/AC3.b: planIntake rejects the ambiguous row; id rows and a single match still plan and commit`, async (t) => {
    const store = await makeStore(t);
    const [ann, bob] = await seed(store, maxAnn, maxBob, maxAnnTwo);
    const plan = await planIntake(store, [
      { name: "Max", species: "dog", "owner.name": "Ann Synthetic", weightKg: "30" },
      { id: ann.id, breed: "Basset" },
      { name: "Max", species: "cat", "owner.name": "Bob Example", breed: "Siamese" },
    ]);
    assert.deepEqual(plan.rejected, [{ row: 1, errors: [AMBIGUOUS] }]);
    assert.deepEqual(plan.items.map(({ row, action, record }) => [row, action, record.id]), [[2, "updated", ann.id], [3, "updated", bob.id]]);
    const summary = await commitIntake(store, plan, ctx("confirm"), quiet);
    assert.deepEqual([summary.created, summary.updated], [0, 2]);
    assert.deepEqual(summary.rejected, [{ row: 1, errors: [AMBIGUOUS] }]);
    assert.equal((await store.findPatient({ id: ann.id })).breed, "Basset");
    assert.equal((await store.findPatient({ id: bob.id })).breed, "Siamese");
    assert.equal((await store.findPatients({ name: "Max" })).length, 3, "nothing created");
    assert.equal((await store.findPatients({ name: "Max" })).filter((p) => p.weightKg === 30).length, 0, "nothing changed by the ambiguous row");
  });

  test(`#89 integration (${label}) C5: a new row that becomes ambiguous between preview and confirm is rejected at confirm; nothing saved`, async (t) => {
    const store = await makeStore(t);
    const plan = await planIntake(store, [{ name: "Max", species: "dog", "owner.name": "Ann Synthetic", breed: "Basset" }]);
    assert.deepEqual(plan.items.map(({ action }) => action), ["created"]);
    await seed(store, maxAnn, maxAnnTwo); // two of Ann's pets named Max are added before confirm
    const summary = await commitIntake(store, plan, ctx("confirm-late"), quiet);
    assert.deepEqual([summary.created, summary.updated], [0, 0]);
    assert.deepEqual(summary.rejected, [{ row: 1, errors: [AMBIGUOUS] }]);
    assert.deepEqual((await store.findPatients({ name: "max" })).map((p) => p.breed), ["Beagle", "Lop"], "neither Max changed; none created");
  });
}

scenarios("SQLite", sqliteStore);
if (process.env.VET_PG_TEST_URL) scenarios("PostgreSQL", postgresStore);
else test("#89 integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
