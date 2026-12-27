// #15 integration tests through the REAL datastore boundary: node:sqlite authority file on disk,
// separate OS processes for crash windows and concurrency, real restarts. Synthetic data only.
// Deliberately imports only the public store/backups modules so the first test can reproduce
// the pre-#15 defect on the legacy JSON implementation.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { createBackups } from "../lib/backups.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";

const AUTHORITY_FILE = "vetscribe.sqlite";
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "storage-child.js");
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

// #209: records are seeded through the explicit one-time import (startup no longer reads the JSON); seed: false
// leaves the legacy files unimported.
async function dataDir(t, { patients = [], visits = [], files = {}, seed = true } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-authority-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "patients.json"), JSON.stringify(patients, null, 2));
  await writeFile(path.join(directory, "visits.json"), JSON.stringify(visits, null, 2));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), content);
  }
  if (seed && (patients.length || visits.length)) await importLegacyFixture(directory);
  return directory;
}
const importCli = (directory) => migrateLegacyJson({ source: directory, dataDir: directory }, { env: { VET_STORAGE: "sqlite" } });

const open = (directory, options = {}) => createStore({
  patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), ...options,
});

async function child(directory, command, args = {}) {
  const proc = spawn(process.execPath, [CHILD, directory, command, JSON.stringify(args)], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  proc.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [code, signal] = await once(proc, "close");
  const lines = stdout.trim().split("\n").filter(Boolean);
  return { code, signal, stderr, result: lines.length ? JSON.parse(lines.at(-1)) : null };
}

const raw = (directory) => new DatabaseSync(path.join(directory, AUTHORITY_FILE));

test("#15 integration 15-A RED reproduction: an evidence append failure never leaves a partial clinical mutation", async (t) => {
  const directory = await dataDir(t, { patients: [{ id: "p-0001", name: "Before", species: "cat" }] });
  const store = open(directory);
  await store.checkReady();
  // Break the change-log path: before #15 the data file was rewritten first and this append then failed.
  await mkdir(path.join(directory, "backups", "changes.jsonl"), { recursive: true });
  let outcome;
  try {
    await store.upsertPatient({ id: "p-0001", name: "After" }, { source: "test", sessionId: "s-red" });
    outcome = "committed";
  } catch {
    outcome = "rejected";
  }
  await store.close?.();
  const restarted = open(directory);
  t.after(() => restarted.close?.());
  const [patient] = await restarted.listPatients();
  if (outcome === "rejected") {
    assert.equal(patient.name, "Before", "a rejected mutation must leave the prior state after restart");
  } else {
    assert.equal(patient.name, "After");
    const events = await restarted.listAuditEvents();
    assert.equal(events.filter((event) => event.action === "patient.update" && event.target.id === "p-0001").length, 1,
      "an acknowledged mutation must have exactly one committed event");
  }
});

test("#15 integration 15-A: a real audit-table insert failure rolls the clinical mutation back across restart", async (t) => {
  const directory = await dataDir(t, { patients: [{ id: "p-0001", name: "Before", species: "cat" }] });
  const store = open(directory);
  await store.checkReady();
  const db = raw(directory);
  db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'synthetic audit outage'); END;");
  await assert.rejects(store.mutatePatient({ id: "p-0001", name: "After" }, { source: "test", requestId: "req-rollback" }));
  await assert.rejects(store.mutatePatient({ name: "Created", species: "dog" }, { source: "test" }));
  assert.deepEqual((await store.listPatients()).map(({ name }) => name), ["Before"]);
  await store.close();

  const restarted = await child(directory, "read");
  assert.equal(restarted.code, 0, restarted.stderr);
  assert.deepEqual(restarted.result.patients.map(({ name }) => name), ["Before"], "no partial clinical result after restart");
  assert.equal(restarted.result.events.some(({ action }) => action.startsWith("patient.")), false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM revisions WHERE kind = 'change'").get().n, 0, "no protected revision committed");
  assert.equal(JSON.parse(await readFile(path.join(directory, "patients.json"), "utf8"))[0].name, "Before", "projection not advanced");

  db.exec("DROP TRIGGER fail_audit");
  db.close();
  const retried = await child(directory, "mutate", { input: { id: "p-0001", name: "After" }, context: { source: "test", requestId: "req-rollback" } });
  assert.equal(retried.code, 0, JSON.stringify(retried.result));
  assert.equal(retried.result.replayed, false, "a rolled-back request ID was never consumed");
  assert.equal(retried.result.record.name, "After");
});

test("#15 integration 15-B: committed mutation event is allowlisted and references a protected revision", async (t) => {
  const directory = await dataDir(t, { patients: [{ id: "p-0001", name: "Synthetic", species: "cat", owner: { name: "Owner A", phone: "555-0100" } }] });
  const store = open(directory);
  t.after(() => store.close());
  await store.bindClinic("north");
  const reviewer = { type: "staff", id: "reviewer-1", clinicId: "north", role: "admin" };
  const { record, event } = await store.mutatePatient(
    { id: "p-0001", owner: { phone: "555-0199" }, weightKg: 4 },
    { source: "chat", sessionId: "s-1", actor: staff, initiator: staff, reviewer, requestId: "req-envelope", causationId: "cause-1", runId: "run-1" },
  );
  assert.equal(record.owner.phone, "555-0199");
  assert.equal(event.schemaVersion, 1);
  assert.ok(Number.isSafeInteger(event.sequence) && event.sequence > 0);
  assert.equal(event.action, "patient.update");
  assert.equal(event.clinicId, "north");
  assert.deepEqual(event.actor, staff);
  assert.deepEqual(event.reviewer, reviewer);
  assert.deepEqual(event.target, { type: "patient", id: "p-0001" });
  assert.equal(event.requestId, "req-envelope");
  assert.equal(event.causationId, "cause-1");
  assert.equal(event.runId, "run-1");
  assert.deepEqual(event.metadata, { fields: ["owner.phone", "weightKg", "weightRecordedAt"], fieldCount: 3, source: "chat" });
  assert.equal(record.weightRecordedAt, record.updatedAt, "weight timestamp is server-owned revision data");
  assert.doesNotMatch(JSON.stringify(await store.listAuditEvents()), /555-01|Owner A|Synthetic/, "no sensitive values in searchable events");

  const backups = createBackups({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), dir: path.join(directory, "backups") });
  const revision = (await backups.listChanges()).find((change) => change.id === event.protectedRevisionRef);
  assert.ok(revision, "protected revision is resolvable from the event reference");
  assert.equal(revision.eventId, event.eventId);
  assert.equal(revision.before.owner.phone, "555-0100");
  assert.equal(revision.after.owner.phone, "555-0199");
  await backups.close?.();

  await assert.rejects(store.mutatePatient({ id: "p-0001", name: "X" }, { actor: { ...staff, clinicId: "south" } }), { code: "AUDIT_CLINIC_MISMATCH" });
  assert.equal((await store.findPatient({ id: "p-0001" })).name, "Synthetic");
});

test("#15 integration 15-C: concurrent writers in separate processes preserve every operation with unique ordered events", async (t) => {
  const directory = await dataDir(t);
  const store = open(directory);
  t.after(() => store.close());
  await store.checkReady();
  const [a, b, c, local] = await Promise.all([
    child(directory, "write-many", { prefix: "A", count: 8 }),
    child(directory, "write-many", { prefix: "B", count: 8 }),
    child(directory, "write-many", { prefix: "C", count: 8 }),
    Promise.all(Array.from({ length: 8 }, (_, i) => store.mutatePatient({ name: `L ${i}`, species: "dog" }, { source: "test" }))),
  ]);
  for (const run of [a, b, c]) assert.equal(run.code, 0, run.stderr + JSON.stringify(run.result));
  const patients = await store.listPatients();
  assert.equal(patients.length, 32);
  assert.equal(new Set(patients.map(({ id }) => id)).size, 32, "no lost update or duplicate generated ID");
  assert.equal(new Set(patients.map(({ name }) => name)).size, 32);
  const events = (await store.listAuditEvents({ limit: 10000 })).filter(({ action }) => action === "patient.create");
  assert.equal(events.length, 32);
  assert.equal(new Set(events.map(({ eventId }) => eventId)).size, 32);
  const sequences = events.map(({ sequence }) => sequence);
  assert.deepEqual(sequences, [...sequences].sort((x, y) => x - y), "listing is ordered by sequence");
  assert.equal(new Set(sequences).size, 32);
  assert.equal(local.length, 8);
  assert.equal(JSON.parse(await readFile(path.join(directory, "patients.json"), "utf8")).length, 0, "legacy JSON is not rewritten");
});

test("#15 integration 15-C: request retries dedupe mutation and event, conflicting reuse is rejected, across restart", async (t) => {
  const directory = await dataDir(t);
  const store = open(directory);
  t.after(() => store.close());
  const context = { source: "ui", actor: { type: "anonymous", id: null, clinicId: null, role: null }, requestId: "req-same" };
  const results = await Promise.all(Array.from({ length: 5 }, () => store.mutatePatient({ name: "Once", species: "cat" }, context)));
  assert.equal(new Set(results.map(({ record }) => record.id)).size, 1);
  assert.equal(new Set(results.map(({ event }) => event.eventId)).size, 1);
  assert.equal(results.filter(({ replayed }) => replayed).length, 4);
  assert.equal((await store.listPatients()).length, 1);

  const restarted = await child(directory, "mutate", { input: { species: "cat", name: "Once" }, context });
  assert.equal(restarted.code, 0, JSON.stringify(restarted.result));
  assert.equal(restarted.result.replayed, true, "retry after restart returns the previous result");
  assert.equal(restarted.result.event.eventId, results[0].event.eventId, "event ID survives retries and restarts");

  await assert.rejects(store.mutatePatient({ name: "Different", species: "cat" }, context), { code: "REQUEST_CONFLICT", status: 409 });
  const conflict = await child(directory, "mutate", { input: { name: "Different", species: "dog" }, context });
  assert.equal(conflict.result.error.code, "REQUEST_CONFLICT");
  await assert.rejects(store.mutateVisit({ patientId: results[0].record.id }, context), { code: "REQUEST_CONFLICT" }, "same key for another operation conflicts");
  assert.equal((await store.listPatients()).length, 1);
  assert.equal((await store.listAuditEvents()).filter(({ requestId }) => requestId === "req-same").length, 1);
  await assert.rejects(store.mutatePatient({ name: "Bad", species: "cat" }, { requestId: "bad id with spaces" }), { code: "AUDIT_INVALID" });
});

test("#15 integration 15-A/C/D: process termination before and after COMMIT recovers consistently on restart", async (t) => {
  const directory = await dataDir(t, { patients: [{ id: "p-0001", name: "Stable", species: "cat" }] });
  const before = await child(directory, "mutate", { input: { name: "Lost", species: "cat" }, context: { requestId: "req-before" }, crashAt: "before-commit" });
  assert.equal(before.signal, "SIGKILL");
  let read = await child(directory, "read");
  assert.deepEqual(read.result.patients.map(({ name }) => name), ["Stable"], "uncommitted mutation is absent after restart");
  assert.equal(read.result.events.some(({ requestId }) => requestId === "req-before"), false);

  const after = await child(directory, "mutate", { input: { name: "Kept", species: "dog" }, context: { requestId: "req-after" }, crashAt: "after-commit" });
  assert.equal(after.signal, "SIGKILL");
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, "patients.json"), "utf8")).map(({ name }) => name), ["Stable"],
    "legacy JSON stays unchanged after commit");
  read = await child(directory, "read");
  assert.deepEqual(read.result.patients.map(({ name }) => name), ["Stable", "Kept"], "committed mutation survives the crash");
  assert.equal(read.result.events.filter(({ requestId }) => requestId === "req-after").length, 1);
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, "patients.json"), "utf8")).map(({ name }) => name), ["Stable"],
    "startup leaves legacy JSON unchanged");
  const retry = await child(directory, "mutate", { input: { name: "Kept", species: "dog" }, context: { requestId: "req-after" } });
  assert.equal(retry.result.replayed, true, "a client retry after a post-commit crash does not duplicate the write");
  assert.equal((await child(directory, "read")).result.patients.length, 2);
  const retried = await child(directory, "mutate", { input: { name: "Lost", species: "cat" }, context: { requestId: "req-before" } });
  assert.equal(retried.result.replayed, false);
});

test("#15/#209 integration 15-D: the explicit legacy import runs once, keeps provenance, and startup never re-reads stale JSON", async (t) => {
  const legacyChange = JSON.stringify({ id: "abcd1234", at: "2026-01-01T00:00:00.000Z", source: "chat", sessionId: "s", type: "patient", recordId: "p-0001", before: null, after: { id: "p-0001", name: "Legacy", species: "cat" } });
  const directory = await dataDir(t, {
    patients: [{ id: "p-0001", name: "Legacy", species: "cat" }, { id: "legacy-ABC", name: null, species: null }],
    visits: [{ id: "x-1", patientId: "p-0001" }],
    files: { "backups/changes.jsonl": legacyChange + "\n" },
    seed: false,
  });
  assert.equal((await importCli(directory)).outcome, "imported");
  const store = open(directory);
  await store.checkReady();
  assert.deepEqual((await store.listPatients()).map(({ id }) => id), ["p-0001", "legacy-ABC"]);
  const migrate = (await store.listAuditEvents()).filter(({ action }) => action === "storage.migrate").filter(({ metadata }) => metadata.patientCount > 0);
  assert.equal(migrate.length, 1);
  assert.deepEqual(migrate[0].metadata, { patientCount: 2, visitCount: 1, changeCount: 1, source: "migration" });
  assert.equal(migrate[0].actor.type, "system");
  const retained = (await readdir(path.join(directory, "backups"))).filter((name) => name.startsWith("legacy-import-"));
  assert.equal(retained.length, 1, "source files are retained");
  assert.deepEqual((await readdir(path.join(directory, "backups", retained[0]))).sort(), ["changes.jsonl", "patients.json", "visits.json"]);
  const backups = createBackups({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), dir: path.join(directory, "backups") });
  assert.equal((await backups.listChanges())[0].id, "abcd1234", "legacy change history stays reviewable");
  await backups.close?.();
  await store.close();

  // After the import legacy JSON is input only: editing it never changes authority, and a different source is refused.
  await writeFile(path.join(directory, "patients.json"), JSON.stringify([{ id: "p-9999", name: "Stale", species: "cat" }]));
  const reopened = open(directory);
  assert.deepEqual((await reopened.listPatients()).map(({ id }) => id), ["p-0001", "legacy-ABC"]);
  await reopened.checkReady();
  const events = (await reopened.listAuditEvents()).filter(({ action }) => action === "storage.migrate").length;
  await reopened.close();
  await assert.rejects(importCli(directory), { code: "ALREADY_IMPORTED_DIFFERENT" });
  const again = open(directory);
  assert.equal((await again.listAuditEvents()).filter(({ action }) => action === "storage.migrate").length, events, "no second import");
  await again.close();
  assert.deepEqual(JSON.parse(await readFile(path.join(directory, "patients.json"), "utf8")).map(({ id }) => id), ["p-9999"], "legacy JSON is not repaired");

  // Deleting the authority after cutover must fail closed instead of starting an empty clinic.
  await rm(path.join(directory, AUTHORITY_FILE));
  const orphan = open(directory);
  await assert.rejects(orphan.checkReady());
  await assert.rejects(orphan.listPatients());
  await orphan.close();
});

test("#15/#209 integration 15-D: malformed or partial legacy input is refused by the import before any authority exists, then imports after repair", async (t) => {
  for (const [label, files] of [
    ["truncated JSON", { "patients.json": "[{\"id\":\"p-1\"" }],
    ["malformed row", { "visits.json": "[null]" }],
    ["duplicate id", { "patients.json": JSON.stringify([{ id: "p-1" }, { id: "p-1" }]) }],
    ["malformed change log", { "backups/changes.jsonl": "{not json\n" }],
  ]) {
    await t.test(label, async (t) => {
      const directory = await dataDir(t, { patients: [{ id: "p-1", name: "Kept", species: "cat" }], files, seed: false });
      await assert.rejects(importCli(directory), { code: "LEGACY_INVALID" });
      assert.equal((await readdir(directory)).includes(AUTHORITY_FILE), false, "no authority created from invalid input");
      await writeFile(path.join(directory, "patients.json"), JSON.stringify([{ id: "p-1", name: "Kept", species: "cat" }]));
      await writeFile(path.join(directory, "visits.json"), "[]");
      await rm(path.join(directory, "backups"), { recursive: true, force: true });
      assert.equal((await importCli(directory)).outcome, "imported");
      const store = open(directory);
      t.after(() => store.close());
      await store.checkReady();
      assert.deepEqual((await store.listPatients()).map(({ name }) => name), ["Kept"]);
    });
  }
  // Startup ignores the same malformed files: the clinic opens empty and ready.
  const ignored = await dataDir(t, { files: { "patients.json": "[{\"id\":", "visits.json": "[null]" }, seed: false });
  const started = open(ignored);
  await started.checkReady();
  assert.deepEqual(await started.listPatients(), []);
  await started.close();
  const empty = await mkdtemp(path.join(os.tmpdir(), "vet-authority-empty-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const fresh = open(empty);
  await fresh.checkReady();
  assert.deepEqual(await fresh.listPatients(), [], "no legacy files is a valid empty clinic");
  await fresh.close();
});

test("#15 integration 15-B: public appendAuditEvent is a durable boundary that rejects mismatches and values; health fails closed", async (t) => {
  const directory = await dataDir(t);
  const store = open(directory);
  t.after(() => store.close());
  await store.bindClinic("north");
  const committed = await store.appendAuditEvent({
    action: "patient.contact.read", outcome: "success", actor: staff, target: { type: "patient", id: "p-0001" },
    requestId: "req-read", metadata: { fields: ["owner.phone"], source: "http" },
  });
  assert.ok(committed.sequence > 0);
  assert.equal(committed.clinicId, "north");
  await assert.rejects(store.appendAuditEvent({ action: "patient.read", actor: { ...staff, clinicId: "south" }, target: { type: "patient", id: "p-1" } }), { code: "AUDIT_CLINIC_MISMATCH" });
  await assert.rejects(store.appendAuditEvent({ action: "patient.read", actor: staff, clinicId: "south", target: { type: "patient", id: "p-1" } }), { code: "AUDIT_CLINIC_MISMATCH" });
  await assert.rejects(store.appendAuditEvent({ action: "patient.read", actor: staff, target: { type: "patient", id: "p-1" }, metadata: { phone: "555-0100" } }), { code: "AUDIT_INVALID" });
  await assert.rejects(store.appendAuditEvent({ action: "patient.read", actor: staff, target: { type: "patient", id: "p-1" }, protectedRevisionRef: "forged" }), { code: "AUDIT_INVALID" });
  const replay = await store.appendAuditEvent({
    action: "patient.contact.read", outcome: "success", actor: staff, target: { type: "patient", id: "p-0001" },
    requestId: "req-read", metadata: { source: "http", fields: ["owner.phone"] },
  });
  assert.equal(replay.eventId, committed.eventId, "same request and action retry returns the committed event");
  await assert.rejects(store.appendAuditEvent({ action: "patient.contact.read", outcome: "denied", actor: staff, target: { type: "patient", id: "p-0001" }, requestId: "req-read" }), { code: "REQUEST_CONFLICT" });

  const events = await store.listAuditEvents();
  assert.deepEqual(events.map(({ sequence }) => sequence), [...events.map(({ sequence }) => sequence)].sort((x, y) => x - y));
  assert.equal((await store.listAuditEvents({ afterSequence: committed.sequence })).length, 0);
  const health = await store.getAuditHealth();
  assert.equal(health.status, "ok");
  assert.equal(health.lastSequence, committed.sequence);
  assert.equal(health.clinicBound, true);
  assert.doesNotMatch(JSON.stringify(health), new RegExp(directory.replaceAll("/", "\\/")));

  const broken = await dataDir(t);
  await writeFile(path.join(broken, AUTHORITY_FILE), "this is not a database file at all, synthetic corruption ".repeat(200));
  const unusable = open(broken);
  t.after(() => unusable.close());
  const unavailable = await unusable.getAuditHealth();
  assert.equal(unavailable.status, "unavailable");
  assert.equal(JSON.stringify(unavailable).includes(broken), false);
  await assert.rejects(unusable.checkReady());
  await assert.rejects(unusable.appendAuditEvent({ action: "patient.read", target: { type: "patient", id: "p-1" } }), { code: "STORAGE_UNAVAILABLE" });
});

test("#15 integration 15-B/C regression: request replay is bound to the bound clinic and the trusted principals", async (t) => {
  const directory = await dataDir(t);
  const store = open(directory);
  t.after(() => store.close());
  await store.bindClinic("north");
  const input = { name: "Replay Guard", species: "cat", owner: { name: "Synthetic Owner", phone: "555-0100" } };
  const first = await store.mutatePatient(input, { source: "ui", actor: staff, requestId: "r1" });
  assert.equal(first.replayed, false);

  // Wrong-clinic actor reusing the same request and input must be rejected before any replay.
  const south = { type: "staff", id: "staff-1", clinicId: "south", role: "veterinarian" };
  await assert.rejects(store.mutatePatient(input, { source: "ui", actor: south, requestId: "r1" }), { code: "AUDIT_CLINIC_MISMATCH" });
  const southChild = await child(directory, "mutate", { input, context: { source: "ui", actor: south, requestId: "r1" } });
  assert.equal(southChild.result.error.code, "AUDIT_CLINIC_MISMATCH");
  assert.equal(southChild.result.record, undefined, "no protected result leaks to another clinic");

  // A different same-clinic principal cannot reuse the original identity evidence or result.
  const other = { type: "staff", id: "staff-2", clinicId: "north", role: "admin" };
  await assert.rejects(store.mutatePatient(input, { source: "ui", actor: other, requestId: "r1" }), { code: "REQUEST_CONFLICT", status: 409 });
  await assert.rejects(store.mutatePatient(input, { source: "ui", requestId: "r1" }), { code: "REQUEST_CONFLICT" }, "unknown actor cannot replay a staff request");
  await assert.rejects(store.mutatePatient(input, { source: "ui", actor: staff, reviewer: other, requestId: "r1" }), { code: "REQUEST_CONFLICT" }, "reviewer is part of the operation");
  const conflictChild = await child(directory, "mutate", { input, context: { source: "ui", actor: other, requestId: "r1" } });
  assert.equal(conflictChild.result.error.code, "REQUEST_CONFLICT");
  assert.equal(conflictChild.result.record, undefined);

  // The same authorized retry still replays the original result and event, in-process and after restart.
  const retry = await store.mutatePatient(input, { source: "ui", actor: staff, requestId: "r1" });
  assert.equal(retry.replayed, true);
  assert.equal(retry.event.eventId, first.event.eventId);
  const restarted = await child(directory, "mutate", { input, context: { source: "ui", actor: staff, requestId: "r1" } });
  assert.equal(restarted.result.replayed, true);
  assert.equal(restarted.result.event.eventId, first.event.eventId);
  assert.equal((await store.listAuditEvents({ requestId: "r1" })).length, 1);
  assert.equal((await store.listPatients()).length, 1);
});

test("#15 integration 15-B regression: appendAuditEvent replay is bound to clinic and actor", async (t) => {
  const directory = await dataDir(t);
  const store = open(directory);
  t.after(() => store.close());
  await store.bindClinic("north");
  const read = { action: "patient_contact_read", outcome: "success", target: { type: "patient", id: "p-0001" }, requestId: "r-read" };
  const first = await store.appendAuditEvent({ ...read, actor: staff });
  await assert.rejects(store.appendAuditEvent({ ...read, actor: { ...staff, clinicId: "south" } }), { code: "AUDIT_CLINIC_MISMATCH" });
  await assert.rejects(store.appendAuditEvent({ ...read, actor: staff, clinicId: "south" }), { code: "AUDIT_CLINIC_MISMATCH" });
  await assert.rejects(store.appendAuditEvent({ ...read, actor: { type: "staff", id: "staff-2", clinicId: "north", role: "admin" } }), { code: "REQUEST_CONFLICT" });
  await assert.rejects(store.appendAuditEvent({ ...read, actor: staff, reviewer: { type: "staff", id: "staff-2", clinicId: "north", role: "admin" } }), { code: "REQUEST_CONFLICT" });
  assert.equal((await store.appendAuditEvent({ ...read, actor: staff })).eventId, first.eventId, "same principal retry replays");
  assert.equal((await store.listAuditEvents({ requestId: "r-read" })).length, 1);
});
