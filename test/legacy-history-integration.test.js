// #21 integration: actual retained source files + the real SQLite authority (createStore) + real child
// processes. No mocks of files, SQLite or the import transaction. Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { AUTHORITY_FILE, createStore } from "../lib/store.js";
import { checkStoredIdentifiers, runLegacyHistoryImport } from "../lib/legacyHistoryImport.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CRASH_CHILD = path.join(HERE, "helpers", "legacy-import-crash-child.js");
const staff = { type: "staff", id: "vet-7", clinicId: "north", role: "veterinarian" };
const SENSITIVE = ["555-022-1111", "int-owner@example.test", "2 Integration Synthetic Road", "synthetic integration note", "shared-browser", "10.22.0.9"];
const noSensitive = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of SENSITIVE) assert.ok(!text.includes(secret), `leaked ${secret}`);
};

const patient = { id: "p-0001", name: "Int Cat", species: "cat", owner: { name: "Int Owner", phone: "555-022-1111", email: "int-owner@example.test", address: "2 Integration Synthetic Road" } };
const legacyChange = (id, at, extra = {}) => ({
  id, at, source: "chat", sessionId: "shared-browser", type: "patient", recordId: "p-0001",
  before: { id: "p-0001", name: "Int Cat" }, after: { ...patient, notes: "synthetic integration note" }, ...extra,
});
const C1 = legacyChange("c1c1c1c1", "2026-01-05T10:00:00.000Z", { before: null, actor: staff });
const C2 = legacyChange("c2c2c2c2", "2026-01-06T10:00:00.000Z", { attribution: "unknown" });
const C3 = legacyChange("c3c3c3c3", "2026-02-01T10:00:00.000Z", { actor: { type: "anonymous", id: null, clinicId: null, role: null } });
const C4 = { id: "c4c4c4c4", at: "2026-02-02T10:00:00.000Z", source: "intake", sessionId: "shared-browser", actor: staff, type: "visit", recordId: "v-0001", before: null, after: { id: "v-0001", patientId: "p-0001", reasonForVisit: "synthetic integration note" } };
const lines = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const activity = (day, extra = {}) => ({ ts: `2026-03-${String(day).padStart(2, "0")}T09:00:00.000Z`, level: "info", event: "api_activity", action: "patient_list_read", outcome: "success", ip: "10.22.0.9", sessionId: "shared-browser", ...extra });

async function volume(t, { changes1 = [C1, C2], changes = [C3, C4], patients = [patient], visits = [{ id: "v-0001", patientId: "p-0001" }], bind = "north" } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "vet-legacy-int-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "memory");
  const backups = path.join(dir, "backups");
  await mkdir(backups, { recursive: true });
  await writeFile(path.join(dir, "patients.json"), JSON.stringify(patients));
  await writeFile(path.join(dir, "visits.json"), JSON.stringify(visits));
  if (changes1) await writeFile(path.join(backups, "changes.1.jsonl"), lines(changes1));
  if (changes) await writeFile(path.join(backups, "changes.jsonl"), lines(changes));
  await importLegacyFixture(dir); // #209: the #15 cutover (canonical legacy revisions) is the explicit one-time import
  const store = open(dir);
  if (bind) await store.bindClinic(bind);
  else await store.checkReady();
  return { root, dir, store };
}
const open = (dir, options = {}) => createStore({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json"), ...options });
const run = (store, dir, options = {}) => runLegacyHistoryImport({ store, dataDir: dir, clinicId: "north", mode: "apply", ...options });
const imported = async (store) => (await store.listAuditEvents({ limit: 10000 })).filter((event) => event.eventId.startsWith("legacy-"));
const summaries = async (store) => (await store.listAuditEvents({ limit: 10000 })).filter((event) => event.action === "storage.legacy_import");
const ledgerCount = (dir) => {
  const db = new DatabaseSync(path.join(dir, AUTHORITY_FILE));
  try { return Number(db.prepare("SELECT count(*) AS n FROM legacy_import_rows").get().n); } finally { db.close(); }
};
const assertBalanced = (report) => {
  assert.equal(report.totals.accepted + report.totals.rejected + report.totals.duplicate, report.totals.total);
  assert.equal(report.totals.balanced, true);
  for (const source of report.sources) assert.equal(source.acceptedCount + source.rejectedCount + source.duplicateCount, source.rowCount, source.label);
  const sum = (object) => Object.values(object).reduce((a, b) => a + b, 0);
  assert.equal(sum(report.rejections), report.totals.rejected);
  assert.equal(sum(report.duplicates), report.totals.duplicate);
};

test("#21 integration: retained sources are inventoried by hash and count; dry-run writes nothing; apply, re-apply, restart and a renamed copy never duplicate", async (t) => {
  const { dir, store } = await volume(t);
  t.after(() => store.close());
  // A post-cutover change is already versioned evidence; its projected line must not be imported again.
  await store.mutatePatient({ id: "p-0001", name: "Int Cat Renamed" }, { actor: staff, source: "http" });
  const before = (await store.listAuditEvents({ limit: 10000 })).length;

  const dry = await run(store, dir, { mode: "dry-run" });
  assert.equal(dry.status, "ok");
  assert.deepEqual(dry.sources.map(({ kind, rowCount }) => [kind, rowCount]), [
    ["canonical_revision", 4], ["retained_change_log", 2], ["retained_change_log", 2], ["change_log", 2], ["change_log", 3],
  ]);
  for (const source of dry.sources) {
    assert.match(source.sha256, /^[0-9a-f]{64}$/);
    assert.ok(source.size > 0);
    assert.ok(!source.label.includes(path.sep) || source.label.startsWith("backups/"), "labels are value-free, not absolute paths");
    assert.ok(!source.label.includes(dir));
  }
  assert.deepEqual(dry.totals, { total: 13, accepted: 4, rejected: 0, duplicate: 9, balanced: true });
  assert.deepEqual(dry.duplicates, { in_run_duplicate: 8, already_captured: 1 });
  assertBalanced(dry);
  assert.equal((await store.listAuditEvents({ limit: 10000 })).length, before, "dry-run commits nothing");
  assert.equal(ledgerCount(dir), 0);
  noSensitive(dry);

  const applied = await run(store, dir);
  assert.deepEqual(applied.totals, dry.totals, "apply matches its dry-run");
  assertBalanced(applied);
  const events = await imported(store);
  assert.equal(events.length, 4);
  assert.deepEqual(events.map((event) => [event.timestamp, event.provenance.identity]).sort(), [
    ["2026-01-05T10:00:00.000Z", "recorded"], ["2026-01-06T10:00:00.000Z", "unknown"], ["2026-02-01T10:00:00.000Z", "recorded"], ["2026-02-02T10:00:00.000Z", "recorded"],
  ]);
  assert.ok(events.every((event) => event.provenance.sourceKind === "canonical_revision" && event.provenance.importedAt !== event.timestamp));
  noSensitive(events);
  const [summary] = await summaries(store);
  assert.deepEqual(summary.metadata, { totalCount: 13, acceptedCount: 4, rejectedCount: 0, duplicateCount: 9, sourceCount: 5, source: "migration" });
  assert.equal(summary.provenance.coverageCutoff, applied.coverage.coverageCutoff);
  assert.equal(summary.eventId, applied.summaryEventId);
  assert.equal(ledgerCount(dir), 4);

  const again = await run(store, dir);
  assert.deepEqual(again.totals, { total: 13, accepted: 0, rejected: 0, duplicate: 13, balanced: true });
  assert.deepEqual(again.duplicates, { previously_imported: 4, in_run_duplicate: 8, already_captured: 1 });
  await store.close();

  const restarted = open(dir);
  t.after(() => restarted.close());
  const renamed = path.join(dir, "..", "renamed-copy.jsonl");
  const retainedDir = (await readdir(path.join(dir, "backups"))).find((name) => name.startsWith("legacy-import-"));
  await copyFile(path.join(dir, "backups", retainedDir, "changes.1.jsonl"), renamed);
  const afterRestart = await run(restarted, dir, { changeLogs: [renamed] });
  assert.equal(afterRestart.totals.accepted, 0, "the same source under another file name adds nothing");
  assert.equal(afterRestart.sources.at(-1).duplicateCount, 2);
  assertBalanced(afterRestart);
  assert.equal((await imported(restarted)).length, 4);
  assert.equal((await summaries(restarted)).length, 3, "each apply run leaves its own reconciled summary");
});

test("#21 integration: supplied logs and overlapping exports count malformed rows, tails and collisions; appended sources import only new rows", async (t) => {
  const { root, dir, store } = await volume(t);
  t.after(() => store.close());
  const supplied = path.join(root, "old-deployment-changes.jsonl");
  await writeFile(supplied, [
    JSON.stringify(legacyChange("5e5e0001", "2026-02-15T10:00:00.000Z", { actor: staff })),
    "{not json",
    JSON.stringify({ ...C1, after: { ...C1.after, name: "Different payload" } }),
    JSON.stringify(legacyChange("5e5e0003", "2026-02-16T10:00:00.000Z", { recordId: "legacy patient 7" })),
    "{\"id\":\"5e5e0002\",\"at\":\"2026-0",
  ].join("\n"));
  const exportA = path.join(root, "activity-a.log");
  const exportB = path.join(root, "activity-b.log");
  await writeFile(exportA, lines([1, 2, 3, 4].map((day) => activity(day))));
  await writeFile(exportB, lines([3, 4, 5, 6].map((day) => activity(day))));

  const first = await run(store, dir, { changeLogs: [supplied], activityExports: [exportA, exportB] });
  assert.deepEqual(first.totals, { total: 25, accepted: 11, rejected: 4, duplicate: 10, balanced: true });
  assert.deepEqual(first.rejections, { malformed_json: 1, id_collision: 1, unsupported_record_id: 1, truncated_tail: 1 });
  assert.deepEqual(first.duplicates, { in_run_duplicate: 10 });
  assertBalanced(first);
  assert.deepEqual(first.rejectedRows.map(({ label, line, code }) => [label, line, code]), [
    ["supplied-change-log-1", 2, "malformed_json"], ["supplied-change-log-1", 3, "id_collision"],
    ["supplied-change-log-1", 4, "unsupported_record_id"], ["supplied-change-log-1", 5, "truncated_tail"],
  ]);
  noSensitive(first);
  const suppliedEvent = (await imported(store)).find((event) => event.provenance.originalId === "5e5e0001");
  assert.equal(suppliedEvent.provenance.identity, "unverified", "a supplied file is not cutover evidence");
  assert.deepEqual(suppliedEvent.actor, { type: "unknown", id: null, clinicId: null, role: null });
  assert.deepEqual(first.coverage.uncertainty, ["identity_unverified_rows", "reads_not_captured", "rejected_rows_present", "rotation_discarded_older_rows"]);
  assert.equal(first.coverage.gaps[0].reason, "no_retained_source_before");
  assert.equal(first.coverage.gaps.at(-1).reason, "before_cutoff");

  await appendFile(exportA, lines([activity(7)]));
  const second = await run(store, dir, { changeLogs: [supplied], activityExports: [exportA, exportB] });
  assert.deepEqual(second.totals, { total: 26, accepted: 1, rejected: 4, duplicate: 21, balanced: true });
  assert.deepEqual(second.duplicates, { previously_imported: 11, in_run_duplicate: 10 });
  assertBalanced(second);
  assert.equal((await imported(store)).length, 12, "only the appended row was new");
  noSensitive(await store.listAuditEvents({ limit: 10000 }));
});

test("#21 integration: a real process crash after a committed batch and a rolled-back batch never duplicate or lose rows", async (t) => {
  const { root, dir, store } = await volume(t, { changes1: null, changes: null });
  const exportPath = path.join(root, "activity.log");
  await writeFile(exportPath, lines([1, 2, 3, 4, 5].map((day) => activity(day))));
  await store.close();

  const child = spawn(process.execPath, [CRASH_CHILD, dir, "north", exportPath, "2"], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const [code] = await once(child, "exit");
  assert.equal(code, 9, `child crashed deliberately after batch 1: ${output}`);

  const reopened = open(dir);
  t.after(() => reopened.close());
  assert.equal((await imported(reopened)).length, 2, "the first batch committed atomically");
  assert.equal(ledgerCount(dir), 2);
  assert.equal((await summaries(reopened)).length, 0, "no summary claims a run that did not finish");
  const retry = await run(reopened, dir, { activityExports: [exportPath], limits: { batchSize: 2 } });
  assert.deepEqual(retry.totals, { total: 5, accepted: 3, rejected: 0, duplicate: 2, balanced: true });
  assert.deepEqual(retry.duplicates, { previously_imported: 2 });
  assert.equal((await imported(reopened)).length, 5);
  await reopened.close();

  // A failure inside the import transaction rolls back the batch's events AND its ledger rows together.
  let armed = false;
  const failing = open(dir, { hooks: { beforeCommit: () => { if (armed) throw new Error("synthetic commit failure"); } } });
  t.after(() => failing.close());
  await appendFile(exportPath, lines([activity(8)]));
  armed = true;
  await assert.rejects(run(failing, dir, { activityExports: [exportPath] }));
  armed = false;
  assert.equal((await imported(failing)).length, 5);
  assert.equal(ledgerCount(dir), 5);
  const recovered = await run(failing, dir, { activityExports: [exportPath] });
  assert.equal(recovered.totals.accepted, 1);
  assert.equal((await imported(failing)).length, 6);
});

test("#21 integration: large exports import in bounded batches; over-cap and mid-run-modified sources refuse before any write", async (t) => {
  const { root, dir, store } = await volume(t, { changes1: null, changes: null });
  t.after(() => store.close());
  const big = path.join(root, "big.log");
  const start = Date.parse("2026-01-01T00:00:00.000Z");
  await writeFile(big, Array.from({ length: 12000 }, (_, i) => JSON.stringify({ ts: new Date(start + i * 1000).toISOString(), event: "api_activity", action: "patient_list_read", outcome: "success" })).join("\n") + "\n");
  const batches = [];
  const healthBefore = (await store.getAuditHealth()).eventCount;
  const report = await run(store, dir, { activityExports: [big], limits: { batchSize: 1000 }, hooks: { onBatchCommitted: (n, size) => batches.push(size) } });
  assert.deepEqual(report.totals, { total: 12000, accepted: 12000, rejected: 0, duplicate: 0, balanced: true });
  assert.equal(batches.length, 12);
  assert.ok(batches.every((size) => size <= 1000));
  assert.equal((await store.getAuditHealth()).eventCount, healthBefore + 12000 + 1, "12000 imported events plus one run summary");
  assert.equal(ledgerCount(dir), 12000);

  const before = ledgerCount(dir);
  const eventsBefore = (await store.getAuditHealth()).eventCount;
  const tooBig = await run(store, dir, { activityExports: [big], limits: { maxBytes: 1000 } });
  assert.deepEqual([tooBig.status, tooBig.code], ["refused", "SOURCE_TOO_LARGE"]);
  const tooMany = await run(store, dir, { activityExports: [big], limits: { maxRows: 100 } });
  assert.deepEqual([tooMany.status, tooMany.code], ["refused", "SOURCE_TOO_MANY_ROWS"]);
  await assert.rejects(run(store, dir, { activityExports: [big], limits: { batchSize: 50000 } }), /batch/i);

  const mutable = path.join(root, "mutable.log");
  await writeFile(mutable, lines([activity(1), { ts: "2026-03-02T09:00:00.000Z", event: "api_activity", action: "patient_list_read", outcome: "success", pad: "x".repeat(300 * 1024) }]));
  const changed = await run(store, dir, { activityExports: [mutable], hooks: { beforeApply: () => appendFile(mutable, lines([activity(9)])) } });
  assert.deepEqual([changed.status, changed.code], ["refused", "SOURCE_CHANGED"]);
  assert.equal(ledgerCount(dir), before, "refused runs write nothing");
  assert.equal((await store.getAuditHealth()).eventCount, eventsBefore);

  const longLine = await run(store, dir, { mode: "dry-run", activityExports: [mutable] });
  assert.deepEqual(longLine.rejections, { line_too_large: 1 }, "an over-long line is counted, never loaded or dropped");
  assertBalanced(longLine);
});

test("#21 integration: the trusted import is unreachable through appendAuditEvent or forged batches; unbound or mismatched clinics refuse", async (t) => {
  const { root, dir, store } = await volume(t, { changes1: null, changes: null });
  t.after(() => store.close());
  const exportPath = path.join(root, "activity.log");
  await writeFile(exportPath, lines([activity(1)]));
  const dry = await run(store, dir, { mode: "dry-run", activityExports: [exportPath], includeCandidates: true });
  const candidate = dry.candidates[0];
  const before = (await store.getAuditHealth()).eventCount;

  await assert.rejects(store.appendAuditEvent({ action: "patient.update", provenance: candidate.event.provenance }), /Invalid audit event/);
  await assert.rejects(store.appendAuditEvent({ action: "patient.update", timestamp: "2020-01-01T00:00:00.000Z" }), /Invalid audit event/);
  await assert.rejects(store.importLegacyAuditBatch({ runId: "run-x", batchId: "run-x-1", rows: [{ ...candidate, event: { ...candidate.event, clinicId: "south" } }] }), /clinic/i);
  await assert.rejects(store.importLegacyAuditBatch({ runId: "run-x", batchId: "run-x-1", rows: [{ ...candidate, event: { ...candidate.event, metadata: { notes: "x" } } }] }), /metadata/i);
  await assert.rejects(store.importLegacyAuditBatch({ runId: "run-x", batchId: "run-x-1", rows: [{ ...candidate, eventId: "x", event: { ...candidate.event, eventId: "legacy-0000" } }] }), /imported/i);
  assert.equal((await store.getAuditHealth()).eventCount, before, "forged batches write nothing");
  assert.ok(!(await readFile(path.join(HERE, "..", "server.js"), "utf8")).includes("importLegacyAuditBatch"), "no HTTP route reaches the trusted import");

  const mismatch = await run(store, dir, { clinicId: "south", activityExports: [exportPath] });
  assert.deepEqual([mismatch.status, mismatch.code], ["refused", "CLINIC_MISMATCH"]);
  const unboundVolume = await volume(t, { changes1: null, changes: null, bind: null });
  t.after(() => unboundVolume.store.close());
  const unbound = await run(unboundVolume.store, unboundVolume.dir, { activityExports: [exportPath] });
  assert.deepEqual([unbound.status, unbound.code], ["refused", "CLINIC_UNBOUND"]);
});

test("#21 integration (R-3): a non-token legacy ID refuses cutover and readiness with value-free guidance; malformed collections still fail closed", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vet-legacy-r3-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "memory");
  await mkdir(dir);
  await writeFile(path.join(dir, "patients.json"), JSON.stringify([patient, { id: "legacy patient 7", name: "Space Pet", owner: { phone: "555-022-1111" } }]));
  await writeFile(path.join(dir, "visits.json"), "[]");
  // #209: the one-time import refuses the unsupported identifier before any authority exists.
  await assert.rejects(migrateLegacyJson({ source: dir, dataDir: dir }, { env: { VET_STORAGE: "sqlite" } }),
    (error) => { assert.equal(error.code, "LEGACY_INVALID"); assert.ok(!error.message.includes("legacy patient 7")); return true; });
  assert.equal((await readdir(dir)).includes(AUTHORITY_FILE), false, "no authority is created from unsupported identifiers");
  const store = open(dir);
  t.after(() => store.close());
  const report = await checkStoredIdentifiers({ store, dataDir: dir });
  assert.deepEqual(report, { authority: "not_created", collections: { patients: { count: 1, positions: [2] }, visits: { count: 0, positions: [] } } });
  noSensitive(report);
  assert.ok(!JSON.stringify(report).includes("legacy patient 7"));

  // An authority that already holds such an ID (imported by an earlier cycle) fails readiness.
  const existing = await volume(t, { changes1: null, changes: null });
  const db = new DatabaseSync(path.join(existing.dir, AUTHORITY_FILE));
  db.prepare("INSERT INTO records (collection, id, position, data) VALUES ('patients', ?, 99, ?)").run("legacy patient 8", JSON.stringify({ id: "legacy patient 8", name: "Space Pet" }));
  db.close();
  await assert.rejects(existing.store.checkReady(), (error) => { assert.match(error.message, /not audit-referenceable/); assert.ok(!error.message.includes("legacy patient 8")); return true; });
  assert.deepEqual(await checkStoredIdentifiers({ store: existing.store, dataDir: existing.dir }), { authority: "present", collections: { patients: { count: 1, positions: [2] }, visits: { count: 0, positions: [] } } });
  await existing.store.close();

  // Malformed clinical collections keep failing closed (#15/#23 unchanged).
  const malformed = path.join(root, "malformed");
  await mkdir(malformed);
  await writeFile(path.join(malformed, "patients.json"), "[null]");
  await writeFile(path.join(malformed, "visits.json"), "[]");
  await assert.rejects(migrateLegacyJson({ source: malformed, dataDir: malformed }, { env: { VET_STORAGE: "sqlite" } }), { code: "LEGACY_INVALID" });
  assert.equal((await readdir(malformed)).includes(AUTHORITY_FILE), false);
});
