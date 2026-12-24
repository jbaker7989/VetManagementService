// #53 MA-11 tester edge cases (round 5 independent review). Synthetic data only.
// Covers gaps beyond the developer's tests: atomicity of the forced path when its own audit or revision write
// fails, a concurrent save racing the guard, --force on an older change, a no-op force, reordering, clinic
// binding of the retained lane and verify's source-chain check on the controlled-substance class.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { PRESCRIPTION_FORCE_ACTION, droppedPrescriptions } from "../lib/prescriptionRetention.js";
import { createBackups } from "../lib/backups.js";
import { openRetainedSource } from "../lib/storage/retainedTables.js";
import { runRetainedArchiveCycle } from "../lib/archive/retained.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { createMemoryArchive, memoryAlerts } from "./helpers/memoryArchive.js";
import { authorityFile, createControlledSubstanceLog, insertControlledRows, MEDICATION, prescriptionStore } from "./helpers/retention.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const REASON = "Synthetic tester reason for a forced removal";

async function savedVisit(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  const snapshotId = await temp.store.snapshot();
  await temp.store.upsertVisit({ id: "v-0001", medications: [MEDICATION] }, { source: "test", sessionId: "rx-edge", actor: staff });
  const [visit] = await temp.store.listVisits();
  assert.ok(visit.medications[0].prescribedAt);
  const change = (await temp.store.listChanges()).find((c) => c.type === "visit" && c.after?.medications?.length === 1);
  const backups = createBackups({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, dir: path.join(path.dirname(temp.patientsPath), "backups"), store: temp.store });
  return { temp, backups, snapshotId, changeId: change.id, saved: visit.medications[0] };
}

// A second connection installs a trigger that aborts one specific write, as a disk or constraint fault would.
function failWrites(temp, name, sql) {
  const db = new DatabaseSync(authorityFile(temp));
  try { db.exec(`CREATE TRIGGER ${name} ${sql}`); } finally { db.close(); }
}
const counts = (temp) => {
  const db = new DatabaseSync(authorityFile(temp), { readOnly: true });
  try {
    return { events: db.prepare("SELECT count(*) AS n FROM audit_events").get().n, revisions: db.prepare("SELECT count(*) AS n FROM revisions").get().n };
  } finally { db.close(); }
};

test("retention-tester: a forced revert whose protected revision cannot be written saves nothing", async (t) => {
  const { temp, backups, changeId, saved } = await savedVisit(t);
  failWrites(temp, "tester_fail_force_revision",
    "BEFORE INSERT ON revisions WHEN NEW.kind = 'prescription_force' BEGIN SELECT RAISE(ABORT, 'synthetic revision fault'); END;");
  const before = counts(temp);
  await assert.rejects(backups.revertChange(changeId, { forcePrescription: { reason: REASON }, actor: staff }));
  assert.deepEqual((await temp.store.listVisits())[0].medications, [saved], "the visit keeps its saved prescription");
  assert.deepEqual(counts(temp), before, "no revert event, no force event and no revision were committed");
});

test("retention-tester: a forced restore whose prescription.force_removed event cannot be written saves nothing", async (t) => {
  const { temp, backups, snapshotId, saved } = await savedVisit(t);
  failWrites(temp, "tester_fail_force_event",
    `BEFORE INSERT ON audit_events WHEN NEW.action = '${PRESCRIPTION_FORCE_ACTION}' BEGIN SELECT RAISE(ABORT, 'synthetic audit fault'); END;`);
  const before = counts(temp);
  await assert.rejects(backups.restoreSnapshot(snapshotId, { forcePrescription: { reason: REASON }, actor: staff }));
  assert.deepEqual((await temp.store.listVisits())[0].medications, [saved]);
  assert.deepEqual(counts(temp), before, "the storage.restore event and restore revision rolled back with it");
});

test("retention-tester: a prescription saved after the precheck is still protected under the write lock", async (t) => {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  const state = await temp.store.readState();
  // Nothing would be dropped at precheck time; a concurrent save lands between precheck and the write.
  await assert.rejects(temp.store.restoreState({ snapshotId: "tester-race-restore", patients: state.patients, visits: state.visits }, {
    beforeApply: async () => { await temp.store.upsertVisit({ id: "v-0001", medications: [MEDICATION] }, { source: "test", sessionId: "rx-race", actor: staff }); },
  }), { code: "PRESCRIPTION_RETENTION" });
  const [visit] = await temp.store.listVisits();
  assert.equal(visit.medications.length, 1);
  assert.ok(visit.medications[0].prescribedAt, "the concurrently saved prescription survived");
});

test("retention-tester: --force on an older change cannot remove a prescription saved by a later change", async (t) => {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  const visit0 = await temp.store.upsertVisit({ patientId: "p-0001", status: "checked-in", assignedVeterinarian: "Dr. Synthetic Vet" },
    { source: "test", sessionId: "create", actor: staff });
  const visitId = visit0?.id ?? (await temp.store.listVisits()).find((v) => v.id !== "v-0001").id;
  const created = (await temp.store.listChanges()).find((c) => c.type === "visit" && c.recordId === visitId && c.before == null);
  assert.ok(created, "the creation change is listed");
  await temp.store.upsertVisit({ id: visitId, medications: [MEDICATION] }, { source: "test", sessionId: "rx-later", actor: staff });
  const backups = createBackups({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, dir: path.join(path.dirname(temp.patientsPath), "backups"), store: temp.store });
  await assert.rejects(backups.revertChange(created.id, { force: true }), { code: "PRESCRIPTION_RETENTION" });
  const visit = (await temp.store.listVisits()).find((v) => v.id === visitId);
  assert.equal(visit?.medications?.length, 1);
});

test("retention-tester: --force-prescription on a revert that drops nothing writes no force_removed event", async (t) => {
  const { temp, backups, saved } = await savedVisit(t);
  await temp.store.upsertVisit({ id: "v-0001", notes: "Synthetic note" }, { source: "test", sessionId: "note", actor: staff });
  const noteChange = (await temp.store.listChanges()).find((c) => c.type === "visit" && c.after?.notes === "Synthetic note");
  await backups.revertChange(noteChange.id, { forcePrescription: { reason: REASON }, actor: staff });
  const [visit] = await temp.store.listVisits();
  assert.deepEqual(visit.medications, [saved]);
  assert.equal(visit.notes ?? null, null);
  assert.ok(!(await temp.store.listAuditEvents({ limit: 1000 })).some((e) => e.action === PRESCRIPTION_FORCE_ACTION));
});

test("retention-tester: reordering saved entries or keeping unsaved drafts is not a drop", () => {
  const saved = (name) => ({ name, dosage: "1", route: "oral", prescribedAt: "2026-12-01T10:00:00.000Z" });
  const before = [{ id: "v1", medications: [saved("A"), saved("B"), { name: "Draft" }] }];
  assert.deepEqual(droppedPrescriptions(before, [{ id: "v1", medications: [saved("B"), saved("A")] }]), []);
  // Key order inside an entry does not matter either.
  assert.deepEqual(droppedPrescriptions(before, [{ id: "v1", medications: [{ prescribedAt: "2026-12-01T10:00:00.000Z", route: "oral", dosage: "1", name: "A" }, saved("B")] }]), []);
  // An empty or non-string prescribedAt is not a saved record.
  assert.deepEqual(droppedPrescriptions([{ id: "v1", medications: [{ name: "X", prescribedAt: "" }, { name: "Y", prescribedAt: 1 }] }], []), []);
});

function retainedPolicy() {
  return validatePolicy({
    policyFormat: 1, policyVersion: "synthetic-tester-1", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      "agent-messages": { bucket: "t-agent-messages", retention: { mode: "COMPLIANCE", days: 1827 } },
      "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: 1827 } },
    },
    classification: [{ match: "storage.*", class: "clinical" }, { match: "visit.*", class: "clinical" }, { match: "agent.*", class: "clinical" }],
    batching: { maxEvents: 2, maxBytes: 65536 },
    delivery: { maxAttempts: 2, baseDelayMs: 1, maxBatchesPerRun: 100, alertAfterMs: 3_600_000 },
    holds: { enabled: true, requiredApprovals: 2 },
    disposition: { enabled: true, requiredApprovals: 2 },
  });
}

async function archiveFixture(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  createControlledSubstanceLog(authorityFile(temp));
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-retention-tester-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  const policy = retainedPolicy();
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  const kit = { ...createMemoryArchive(policy), signer: createSigner({ privateKeyPem, keyId: "tester" }), publicKeyPem, alerts: memoryAlerts() };
  const source = openRetainedSource({ file: authorityFile(temp) });
  t.after(() => source.close());
  return { temp, checkpointDir, policy, kit, source };
}

test("retention-tester: the retained lane refuses a clinic id that does not match the volume binding", async (t) => {
  const { temp, checkpointDir, policy, kit, source } = await archiveFixture(t);
  insertControlledRows(authorityFile(temp), 2);
  const result = await runRetainedArchiveCycle({ store: temp.store, source, policy, clinicId: "south", writer: kit.writer, checkpointDir,
    signer: kit.signer, alerts: kit.alerts.sink, nodeEnv: "test" });
  assert.notEqual(result.status, "ok", JSON.stringify(result));
  assert.equal(result.classes["controlled-substances"].archivedEvents, 0);
  assert.deepEqual(kit.puts, [], "nothing is sent for another clinic");
});

test("retention-tester: verify reports a broken prev_hash link in archived controlled-substance rows", async (t) => {
  const { temp, checkpointDir, policy, kit, source } = await archiveFixture(t);
  const file = authorityFile(temp);
  insertControlledRows(file, 2);
  // A row whose prev_hash does not link to the previous row (the source chain is broken at seq 3).
  const db = new DatabaseSync(file);
  try {
    db.prepare(`INSERT INTO controlled_substance_log (entry_id, visit_id, patient_id, drug_name, fda_reference, schedule, quantity, units,
      prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run("entry-x", "visit-x", "patient-x", "Synthetic Schedule Drug", null, "II", 1, "tablets", "Dr. Synthetic Vet", "AS0000000",
        "2026-12-20T10:00:00.000Z", "staff-1", "event-x", "f".repeat(64), "e".repeat(64));
  } finally { db.close(); }
  const run = await runRetainedArchiveCycle({ store: temp.store, source, policy, clinicId: "north", writer: kit.writer, checkpointDir,
    signer: kit.signer, alerts: kit.alerts.sink, nodeEnv: "test" });
  assert.equal(run.classes["controlled-substances"].archivedEvents, 3, JSON.stringify(run));
  const report = await verifyArchive({ operator: kit.operator, policy, publicKeyPem: kit.publicKeyPem, clinicId: "north" });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.archiveClass === "controlled-substances" && p.code === "source_chain_mismatch" && p.sequence === 3),
    JSON.stringify(report.problems));
});
