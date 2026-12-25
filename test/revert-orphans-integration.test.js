// #90 INTEGRATION: store.revertChange over a real authority (SQLite always; PostgreSQL 16 too when VET_PG_TEST_URL
// is set). Reverting a patient creation that visits still reference is always refused and changes nothing.
// Reverting a visit creation that has medication entries is refused unless removePrescriptions carries a valid
// reason; the forced path commits visit.revert_prescription_removed and a protected revision in the same
// transaction as the revert. A visit with no medications reverts as before. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createStore } from "../lib/store.js";
import { createBackups } from "../lib/backups.js";
import { createVeterinarianRoster } from "../lib/veterinarians.js";
import { VISIT_REVERT_PRESCRIPTION_ACTION, VISIT_REVERT_PRESCRIPTION_REVISION } from "../lib/revertGuards.js";
import { PRESCRIPTION_FORCE_ACTION } from "../lib/prescriptionRetention.js";
import { TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { authorityFile, MEDICATION, prescriptionStore } from "./helpers/retention.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const REASON = "Visit was opened on the wrong patient during a training session";

async function roster(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-revert-roster-"));
  const file = path.join(dir, "veterinarians.json");
  await writeFile(file, JSON.stringify([{ id: "v1", name: "Dr. Synthetic Vet", staffId: "vet" }]));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return createVeterinarianRoster({ path: file });
}

// SQLite: the recovery API exactly as scripts/restore.js builds it, so a refusal can also be checked for "no
// safety snapshot". Revisions are read straight from the authority file.
async function sqliteFixture(t) {
  const temp = await prescriptionStore({ visits: [] });
  t.after(() => temp.close());
  const backups = createBackups({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, dir: path.join(path.dirname(temp.patientsPath), "backups"), store: temp.store });
  const revisions = async () => {
    const db = new DatabaseSync(authorityFile(temp), { readOnly: true });
    try { return db.prepare("SELECT revision_id AS revisionId, kind, entry FROM revisions ORDER BY seq").all().map((r) => ({ ...r, entry: JSON.parse(r.entry) })); } finally { db.close(); }
  };
  return { store: temp.store, revert: (id, options) => backups.revertChange(id, options), snapshots: async () => (await backups.listSnapshots()).length, revisions };
}

async function postgresFixture(t) {
  const { postgresFactory } = await import("./storage-contract/postgresFactory.js");
  const fixture = await postgresFactory(t);
  const store = createStore({
    patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"),
    authority: fixture.authority, veterinarians: await roster(t), clinicLocation: TEST_CLINIC_LOCATION,
  });
  const revisions = async () => (await fixture.authority.read(async (tx) => await tx.listRevisions()))
    .map(({ revisionId, kind, entry }) => ({ revisionId, kind, entry }));
  return { store, revert: (id, options) => store.revertChange(id, options), snapshots: async () => 0, revisions };
}

const creationOf = async (store, type, recordId) => (await store.listChanges()).find((c) => c.type === type && c.recordId === recordId && c.before == null);
const state = async (store) => ({ patients: await store.listPatients(), visits: await store.listVisits(), events: (await store.listAuditEvents({ limit: 1000 })).length });

function scenarios(label, makeFixture) {
  test(`#90 integration (${label}): reverting a patient creation that visits reference is always refused and changes nothing`, async (t) => {
    const fx = await makeFixture(t);
    const { record: patient } = await fx.store.mutatePatient({ name: "SyntheticOrphan", species: "cat" }, { source: "test", sessionId: "p", actor: staff });
    const { record: visit } = await fx.store.mutateVisit({ patientId: patient.id, status: "checked-in" }, { source: "test", sessionId: "v", actor: staff });
    const patientChange = await creationOf(fx.store, "patient", patient.id);
    const before = await state(fx.store);
    const revisionsBefore = await fx.revisions();
    const snapshotsBefore = await fx.snapshots();

    for (const options of [{}, { force: true }, { force: true, forcePrescription: { reason: REASON }, removePrescriptions: { reason: REASON } }]) {
      await assert.rejects(fx.revert(patientChange.id, { ...options, actor: staff }), (error) =>
        error.code === "REVERT_PATIENT_HAS_VISITS" && error.status === 409 && error.message.includes(visit.id) && /--force does not override/.test(error.message));
    }
    assert.deepEqual(await state(fx.store), before, "no record or audit event changed");
    assert.deepEqual(await fx.revisions(), revisionsBefore, "no revision was written");
    assert.equal(await fx.snapshots(), snapshotsBefore, "a refused revert takes no safety snapshot");

    // A visit with no medications reverts as before; then the patient has no visits and its creation reverts.
    await fx.revert((await creationOf(fx.store, "visit", visit.id)).id, { actor: staff });
    assert.deepEqual(await fx.store.listVisits(), []);
    await fx.revert(patientChange.id, { actor: staff });
    assert.equal((await fx.store.listPatients()).some((p) => p.id === patient.id), false);
    const actions = (await fx.store.listAuditEvents({ limit: 1000 })).map((e) => e.action);
    assert.ok(actions.includes("visit.revert") && actions.includes("patient.revert"));
    assert.ok(!actions.includes(VISIT_REVERT_PRESCRIPTION_ACTION), "a visit with no medications needs no flag and writes no removal event");
  });

  test(`#90 integration (${label}): deleting a visit with medications needs --remove-prescriptions and a reason, and is audited`, async (t) => {
    const fx = await makeFixture(t);
    const { record: patient } = await fx.store.mutatePatient({ name: "SyntheticRx", species: "dog", owner: { name: "Synthetic Owner" } }, { source: "test", sessionId: "p", actor: staff });
    const { record: visit } = await fx.store.mutateVisit({ patientId: patient.id, status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" }, { source: "test", sessionId: "v", actor: staff });
    await fx.store.mutateVisit({ id: visit.id, medications: [MEDICATION] }, { source: "test", sessionId: "rx", actor: staff });
    const saved = (await fx.store.listVisits()).find((v) => v.id === visit.id).medications[0];
    assert.ok(saved.prescribedAt, "the entry is a saved prescription record");
    const change = await creationOf(fx.store, "visit", visit.id);
    const before = await state(fx.store);
    const revisionsBefore = await fx.revisions();
    const snapshotsBefore = await fx.snapshots();

    await assert.rejects(fx.revert(change.id, { force: true }), (error) =>
      error.code === "PRESCRIPTION_RETENTION" && /1 medication entry/.test(error.message) && /--remove-prescriptions --reason/.test(error.message));
    // #53's --force-prescription does not cover deleting the whole visit.
    await assert.rejects(fx.revert(change.id, { force: true, forcePrescription: { reason: REASON } }), { code: "PRESCRIPTION_RETENTION" });
    await assert.rejects(fx.revert(change.id, { force: true, removePrescriptions: { reason: "short" } }), { code: "PRESCRIPTION_FORCE_REASON_INVALID" });
    assert.deepEqual(await state(fx.store), before, "nothing changed");
    assert.deepEqual(await fx.revisions(), revisionsBefore);
    assert.equal(await fx.snapshots(), snapshotsBefore, "a refused revert takes no safety snapshot");

    await fx.revert(change.id, { force: true, removePrescriptions: { reason: REASON }, actor: staff });
    assert.equal((await fx.store.listVisits()).some((v) => v.id === visit.id), false, "the visit is deleted");
    const events = await fx.store.listAuditEvents({ limit: 1000 });
    const removal = events.find((e) => e.action === VISIT_REVERT_PRESCRIPTION_ACTION);
    assert.ok(removal, "visit.revert_prescription_removed is audited");
    assert.deepEqual([removal.outcome, removal.target, removal.metadata, removal.scope?.recordIds], ["success", { type: "change", id: change.id }, { count: 1, source: "recovery" }, [visit.id]]);
    const revert = events.find((e) => e.action === "visit.revert");
    assert.equal(removal.causationId, revert.eventId, "the removal event is caused by the revert it commits with");
    assert.ok(!JSON.stringify(removal).includes(REASON), "the free-text reason never enters audit metadata");
    assert.ok(!events.some((e) => e.action === PRESCRIPTION_FORCE_ACTION), "one dedicated event, not #53's force event");

    const revisionsAfter = await fx.revisions();
    assert.deepEqual(revisionsAfter.slice(0, revisionsBefore.length), revisionsBefore, "earlier revisions are untouched");
    const kept = revisionsAfter.find((r) => r.kind === VISIT_REVERT_PRESCRIPTION_REVISION);
    assert.equal(kept.revisionId, removal.protectedRevisionRef);
    assert.deepEqual([kept.entry.reason, kept.entry.target, kept.entry.entries.map((e) => e.medication)], [REASON, { type: "change", id: change.id }, [saved]]);
  });
}

scenarios("SQLite", sqliteFixture);
if (process.env.VET_PG_TEST_URL) scenarios("PostgreSQL", postgresFixture);
else test("#90 integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
