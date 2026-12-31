// #53 MA-11 INTEGRATION tests across real boundaries: the node:sqlite clinic authority (triggers, read-only
// retained-table source, revert/restore recovery transactions) and the full archive pipeline (delivery,
// checkpoint journal, signing, verification, reconcile and isolated restore) against an in-memory WORM
// transport that implements the role contract in lib/archive/port.js. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { RETAINED_TABLES, openRetainedSource, presentRetainedTables } from "../lib/storage/retainedTables.js";
import { runRetainedArchiveCycle, reconcileRetained, retainedCheckpointDir } from "../lib/archive/retained.js";
import { runArchiveCycle } from "../lib/archive/delivery.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { restoreArchive, RESTORE_DB } from "../lib/archive/restore.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { PRESCRIPTION_FORCE_ACTION } from "../lib/prescriptionRetention.js";
import { createBackups } from "../lib/backups.js";
import { createMemoryArchive, memoryAlerts } from "./helpers/memoryArchive.js";
import { authorityFile, createControlledSubstanceLog, insertControlledRows, MEDICATION, prescriptionStore } from "./helpers/retention.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const FIVE_YEARS = 1827;
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

function policyFor({ retained = true } = {}) {
  return validatePolicy({
    policyFormat: 1, policyVersion: "synthetic-retention-1", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      ...(retained ? {
        "agent-messages": { bucket: "t-agent-messages", retention: { mode: "COMPLIANCE", days: FIVE_YEARS } },
        "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: FIVE_YEARS } },
      } : {}),
    },
    classification: [
      { match: "storage.*", class: "clinical" }, { match: "patient.*", class: "clinical" }, { match: "visit.*", class: "clinical" },
      { match: "agent.*", class: "clinical" }, { match: "prescription.*", class: "clinical" },
    ],
    batching: { maxEvents: 3, maxBytes: 65536 },
    delivery: { maxAttempts: 2, baseDelayMs: 1, maxBatchesPerRun: 100, alertAfterMs: 3_600_000 },
    holds: { enabled: true, requiredApprovals: 2 },
    disposition: { enabled: true, requiredApprovals: 2 },
  });
}

async function clinicWithRetainedRows(t, { messages = 4, controlled = 5, createLog = true } = {}) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  for (let i = 1; i <= messages; i += 1) {
    await temp.store.appendAgentMessage({
      conversationId: "conv-1", fromAgent: i % 2 ? "clinic" : "rx-recommendation", toAgent: i % 2 ? "rx-recommendation" : "clinic",
      kind: i % 2 ? "request" : "response", content: `Synthetic agent message ${i}`, initiator: staff,
    }, { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
  }
  if (createLog) {
    createControlledSubstanceLog(authorityFile(temp));
    insertControlledRows(authorityFile(temp), controlled);
  }
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-retention-ckpt-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  return { temp, checkpointDir, file: authorityFile(temp) };
}

function archiveKit(policy) {
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  return { ...createMemoryArchive(policy), signer: createSigner({ privateKeyPem, keyId: "retention-int" }), publicKeyPem, alerts: memoryAlerts() };
}

test("retention-integration: every retained table that exists blocks UPDATE and DELETE in the real authority", async (t) => {
  const { temp, file } = await clinicWithRetainedRows(t, { messages: 1, controlled: 1 });
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const present = presentRetainedTables(db);
  // Both retained tables ship with the authority now that #51 (controlled_substance_log, K4) has merged.
  assert.ok(present.includes("agent_messages"));
  assert.ok(present.includes("controlled_substance_log"));
  let protectedCount = 0;
  for (const { table } of RETAINED_TABLES.filter(({ table }) => present.includes(table))) {
    const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?").all(table).map((r) => r.name);
    assert.ok(triggers.length >= 2, `${table} must have its no-update and no-delete triggers`);
    assert.throws(() => db.exec(`DELETE FROM ${table}`), /append-only/, `${table} DELETE must be blocked`);
    assert.throws(() => db.exec(`UPDATE ${table} SET hash = hash`), /append-only/, `${table} UPDATE must be blocked`);
    protectedCount += 1;
  }
  assert.equal(protectedCount, RETAINED_TABLES.length);
  assert.equal((await temp.store.listAgentMessages()).length, 1);
});

test("retention-integration: pre-hop SQLite records are readable and missing required columns fail closed", async (t) => {
  const { file } = await clinicWithRetainedRows(t, { messages: 1, controlled: 0 });
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  db.exec("ALTER TABLE agent_messages DROP COLUMN parent_message_id; ALTER TABLE agent_messages DROP COLUMN depth");
  const source = openRetainedSource({ file });
  t.after(() => source.close());
  const [row] = source.listRows("agent_messages");
  assert.deepEqual([row.content, row.parent_message_id, row.depth], ["Synthetic agent message 1", null, null]);
  db.exec("ALTER TABLE agent_messages RENAME COLUMN content TO unavailable_content");
  assert.throws(() => source.listRows("agent_messages"), { code: "ARCHIVE_SOURCE_UNAVAILABLE" });
});

test("retention-integration: no code path deletes, updates, drops or alters a retained table (grep guard)", () => {
  const roots = ["lib", "scripts", "server.js", "mcp", "bin"].map((p) => path.join(repo, p));
  const files = [];
  const walk = (entry) => {
    let info;
    try { info = statSync(entry); } catch { return; }
    if (info.isDirectory()) { for (const name of readdirSync(entry)) if (name !== "node_modules") walk(path.join(entry, name)); }
    else if (/\.((c|m)?js|sql)$/.test(entry)) files.push(entry);
  };
  roots.forEach(walk);
  assert.ok(files.length > 20);
  // #142 DB-09: the guard covers the SQL migrations too (lib/storage/migrations/**/*.sql).
  assert.ok(files.filter((file) => file.endsWith(".sql")).length >= 3, "SQL migrations are scanned");
  const names = RETAINED_TABLES.map(({ table }) => table).join("|");
  const forbidden = new RegExp(`\\b(DELETE\\s+FROM|UPDATE|TRUNCATE(\\s+TABLE)?(\\s+ONLY)?|DROP\\s+TABLE(\\s+IF\\s+EXISTS)?|ALTER\\s+TABLE(\\s+IF\\s+EXISTS)?(\\s+ONLY)?|INSERT\\s+OR\\s+REPLACE\\s+INTO|REPLACE\\s+INTO|DROP\\s+TRIGGER(\\s+IF\\s+EXISTS)?\\s+\\w+\\s+ON)\\s+["'\`]?(\\w+\\.)?(${names})\\b`, "i");
  // No grant of a destructive privilege on a retained table, in SQL or in a runner.
  const grant = new RegExp(`\\bGRANT\\b[^;\\n]{0,80}\\b(UPDATE|DELETE|TRUNCATE|ALL)\\b[^;\\n]{0,80}\\bON\\b[^;\\n]{0,40}\\b(${names})\\b`, "i");
  for (const planted of ["DELETE FROM vetscribe.agent_messages", "TRUNCATE TABLE controlled_substance_log", "DROP TRIGGER append_only ON agent_messages",
    "ALTER TABLE ONLY controlled_substance_log DISABLE TRIGGER append_only", 'UPDATE "agent_messages" SET content = \'\'']) assert.match(planted, forbidden);
  for (const planted of ["GRANT DELETE ON agent_messages TO vetscribe_app", "GRANT ALL PRIVILEGES ON TABLE vetscribe.controlled_substance_log TO x"]) assert.match(planted, grant);
  assert.deepEqual(files.filter((file) => grant.test(readFileSync(file, "utf8"))).map((file) => path.relative(repo, file)), []);
  // #56: only the two reviewed nullable additions are allowed, in their SQLite and PostgreSQL upgrade sites.
  const hopAdditions = {
    "lib/storage/sqliteAuthority.js": [
      `db.exec("ALTER TABLE agent_messages ADD COLUMN parent_message_id TEXT")`,
      `db.exec("ALTER TABLE agent_messages ADD COLUMN depth INTEGER")`,
    ],
    "lib/storage/migrations/pg/010-agent-hops.sql": [
      "ALTER TABLE agent_messages ADD COLUMN parent_message_id text;",
      "ALTER TABLE agent_messages ADD COLUMN depth integer;",
    ],
  };
  const offenders = files.filter((file) => {
    const allowed = hopAdditions[path.relative(repo, file)] ?? [];
    let source = readFileSync(file, "utf8");
    for (const statement of allowed) source = source.replace(statement, "");
    return forbidden.test(source);
  }).map((file) => path.relative(repo, file));
  assert.deepEqual(offenders, []);
  // And no purge or retention job targets them: the only references outside storage are read-only.
  const purge = new RegExp(`(purge|prune|vacuum)[^\\n]{0,80}(${names})`, "i");
  assert.deepEqual(files.filter((file) => purge.test(readFileSync(file, "utf8"))).map((file) => path.relative(repo, file)), []);
});

test("retention-integration: the read-only source treats an absent retained table as having no rows", async (t) => {
  const { file } = await clinicWithRetainedRows(t, { messages: 2, createLog: false });
  // The authority creates controlled_substance_log (#51) on open, so drop it to model a database from before #51.
  const legacy = new DatabaseSync(file);
  legacy.exec("DROP TABLE IF EXISTS controlled_substance_log");
  legacy.close();
  const source = openRetainedSource({ file });
  t.after(() => source.close());
  const tables = source.tables();
  assert.deepEqual(tables.map(({ table, present, lastSequence }) => [table, present, lastSequence]),
    [["agent_messages", true, 2], ["controlled_substance_log", false, 0]]);
  assert.deepEqual(source.listRows("controlled_substance_log", { afterSeq: 0, limit: 10 }), []);
  assert.equal(source.listRows("agent_messages", { afterSeq: 0, limit: 10 }).length, 2);
  assert.throws(() => source.listRows("audit_events", { afterSeq: 0, limit: 10 }), TypeError);
  // The source is read-only: it never creates an authority where none exists.
  const missing = path.join(path.dirname(file), "missing", "vetscribe.sqlite");
  assert.throws(() => openRetainedSource({ file: missing }), { code: "ARCHIVE_SOURCE_UNAVAILABLE" });
  assert.throws(() => statSync(missing), { code: "ENOENT" });
});

test("retention-integration: agent messages, controlled-substance rows and agent.message events archive, verify, reconcile and restore", async (t) => {
  const { temp, checkpointDir, file } = await clinicWithRetainedRows(t, { messages: 4, controlled: 5 });
  const policy = policyFor();
  const kit = archiveKit(policy);
  const base = { store: temp.store, policy, clinicId: "north", writer: kit.writer, signer: kit.signer, alerts: kit.alerts.sink, nodeEnv: "test" };

  // agent.message audit events are archived with the audit classes (here: clinical).
  const audit = await runArchiveCycle({ ...base, checkpointDir });
  assert.equal(audit.status, "ok", JSON.stringify(audit));

  const source = openRetainedSource({ file });
  t.after(() => source.close());
  const first = await runRetainedArchiveCycle({ ...base, source, checkpointDir });
  assert.equal(first.status, "ok", JSON.stringify(first));
  assert.deepEqual(Object.fromEntries(Object.entries(first.classes).map(([k, v]) => [k, [v.status, v.archivedEvents, v.lastSequence]])),
    { "agent-messages": ["ok", 4, 4], "controlled-substances": ["ok", 5, 5] });
  // Re-running sends nothing new; new rows continue the per-class chain.
  insertControlledRows(file, 2, { startAt: 6 });
  const second = await runRetainedArchiveCycle({ ...base, source, checkpointDir });
  assert.deepEqual([second.classes["controlled-substances"].archivedEvents, second.classes["agent-messages"].archivedEvents], [2, 0]);

  const report = await verifyArchive({ operator: kit.operator, policy, publicKeyPem: kit.publicKeyPem, clinicId: "north" });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  const audited = await temp.store.listAuditEvents({ limit: 1000 });
  assert.equal(report.eventCount, audited.length, "audit coverage is unchanged by retained classes");
  assert.ok(audited.filter((e) => e.action === "agent.message").every((e) => report.eventIds.includes(e.eventId)));
  assert.deepEqual(Object.fromEntries(Object.entries(report.retained).map(([k, v]) => [k, [v.table, v.rowCount, v.firstSequence, v.lastSequence]])),
    { "agent-messages": ["agent_messages", 4, 1, 4], "controlled-substances": ["controlled_substance_log", 7, 1, 7] });

  // Isolated restore keeps every retained row next to the audit events.
  const restoreDir = path.join(checkpointDir, "..", `${path.basename(checkpointDir)}-restore`);
  t.after(() => rm(restoreDir, { recursive: true, force: true }));
  const restored = await restoreArchive({ operator: kit.operator, policy, publicKeyPem: kit.publicKeyPem, clinicId: "north", destination: restoreDir, forbiddenPaths: [checkpointDir, temp.directory] });
  assert.deepEqual(restored.retained, { "agent-messages": 4, "controlled-substances": 7 });
  const db = new DatabaseSync(path.join(restoreDir, RESTORE_DB), { readOnly: true });
  const rows = db.prepare("SELECT archive_class, table_name, sequence, record_id, record FROM archived_retained_rows ORDER BY archive_class, sequence").all();
  db.close();
  assert.equal(rows.length, 11);
  const message = JSON.parse(rows.find((r) => r.archive_class === "agent-messages").record);
  assert.equal(message.row.content, "Synthetic agent message 1");

  // A lost retained checkpoint is rebuilt by operator reconcile from the verified archive and the source.
  await rm(retainedCheckpointDir(checkpointDir, "controlled-substances"), { recursive: true, force: true });
  const reconciled = await reconcileRetained({ ...base, operator: kit.operator, source, publicKeyPem: kit.publicKeyPem, checkpointDir });
  assert.equal(reconciled.classes["controlled-substances"].status, "reconciled");
  assert.equal(reconciled.classes["controlled-substances"].lastSequence, 7);
  const after = await runRetainedArchiveCycle({ ...base, source, checkpointDir });
  assert.equal(after.classes["controlled-substances"].archivedEvents, 0, "nothing is re-sent after reconcile");

  // Tampering with one archived row is detected by the signature, hash and chain checks.
  kit.tamper("agent-messages", (body) => body.replace("Synthetic agent message 2", "Synthetic agent message Z"));
  const broken = await verifyArchive({ operator: kit.operator, policy, publicKeyPem: kit.publicKeyPem, clinicId: "north" });
  assert.equal(broken.ok, false);
  assert.ok(broken.problems.some((p) => p.archiveClass === "agent-messages" && p.code === "event_hash_mismatch"));
});

test("retention-integration: a retained table with rows and no five-year class refuses, sending nothing for it", async (t) => {
  const { temp, checkpointDir, file } = await clinicWithRetainedRows(t, { messages: 2, controlled: 1 });
  const policy = policyFor({ retained: false });
  const kit = archiveKit(policy);
  const source = openRetainedSource({ file });
  t.after(() => source.close());
  const result = await runRetainedArchiveCycle({ store: temp.store, source, policy, clinicId: "north", writer: kit.writer, checkpointDir,
    signer: kit.signer, alerts: kit.alerts.sink, nodeEnv: "test" });
  assert.equal(result.status, "refused");
  assert.equal(result.code, "POLICY_RETENTION_REQUIRED");
  assert.deepEqual(kit.puts, []);
  assert.ok(kit.alerts.received.some((a) => a.alert === "archive_policy_refused" && a.details.code === "POLICY_RETENTION_REQUIRED"));

  // With no rows (and the #51 table absent), the same policy has nothing to refuse.
  const empty = await clinicWithRetainedRows(t, { messages: 0, createLog: false });
  const emptySource = openRetainedSource({ file: empty.file });
  t.after(() => emptySource.close());
  const none = await runRetainedArchiveCycle({ store: empty.temp.store, source: emptySource, policy, clinicId: "north", writer: kit.writer,
    checkpointDir: empty.checkpointDir, signer: kit.signer, alerts: kit.alerts.sink, nodeEnv: "test" });
  assert.equal(none.status, "ok");
  assert.deepEqual(Object.values(none.classes).map((c) => c.status), ["empty", "empty"]);
});

async function visitWithSavedPrescription(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  const snapshotId = await temp.store.snapshot(); // a point before the prescription existed
  assert.ok(snapshotId);
  await temp.store.upsertVisit({ id: "v-0001", medications: [MEDICATION] }, { source: "test", sessionId: "rx-1", actor: staff });
  const [visit] = await temp.store.listVisits();
  assert.ok(visit.medications[0].prescribedAt, "the entry is a saved prescription record");
  const change = (await temp.store.listChanges()).find((c) => c.type === "visit" && c.after?.medications?.length === 1);
  // The recovery API exactly as scripts/restore.js builds it.
  const backups = createBackups({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, dir: path.join(path.dirname(temp.patientsPath), "backups"), store: temp.store });
  return { temp, backups, snapshotId, changeId: change.id, saved: visit.medications[0] };
}

const revisionRows = (temp) => {
  const db = new DatabaseSync(authorityFile(temp), { readOnly: true });
  try { return db.prepare("SELECT seq, revision_id, kind, entry FROM revisions ORDER BY seq").all(); } finally { db.close(); }
};

test("retention-integration: revert refuses to drop a saved prescription unless forced with a reason, and history keeps it", async (t) => {
  const { temp, backups, changeId, saved } = await visitWithSavedPrescription(t);
  const eventsBefore = (await temp.store.listAuditEvents({ limit: 1000 })).length;
  const revisionsBefore = revisionRows(temp);
  const snapshotsBefore = (await backups.listSnapshots()).length;

  await assert.rejects(backups.revertChange(changeId), (error) =>
    error.code === "PRESCRIPTION_RETENTION" && /1 saved prescription record/.test(error.message) && /--force-prescription --reason/.test(error.message));
  // --force (the changed-since override) does not override the prescription guard.
  await assert.rejects(backups.revertChange(changeId, { force: true }), { code: "PRESCRIPTION_RETENTION" });
  await assert.rejects(backups.revertChange(changeId, { forcePrescription: { reason: "short" } }), { code: "PRESCRIPTION_FORCE_REASON_INVALID" });
  assert.deepEqual((await temp.store.listVisits())[0].medications, [saved], "nothing changed");
  assert.equal((await temp.store.listAuditEvents({ limit: 1000 })).length, eventsBefore);
  assert.equal((await backups.listSnapshots()).length, snapshotsBefore, "a refused revert takes no safety snapshot");

  const reason = "Entered on the wrong patient record by mistake";
  await backups.revertChange(changeId, { forcePrescription: { reason }, actor: staff });
  assert.deepEqual((await temp.store.listVisits())[0].medications, []);
  const events = await temp.store.listAuditEvents({ limit: 1000 });
  const forced = events.find((e) => e.action === PRESCRIPTION_FORCE_ACTION);
  assert.ok(forced, "prescription.force_removed is audited");
  assert.deepEqual([forced.target, forced.metadata, forced.outcome], [{ type: "change", id: changeId }, { count: 1, source: "recovery" }, "success"]);
  assert.ok(events.some((e) => e.action === "visit.revert" && e.requestId === forced.requestId), "forced event and revert commit together");
  assert.ok(!JSON.stringify(forced).includes(reason), "the free-text reason never enters audit metadata");

  // Protected revision history is append-only: every earlier revision is still there, byte for byte, and the
  // forced-removal revision keeps the reason and the exact removed entry.
  const revisionsAfter = revisionRows(temp);
  assert.deepEqual(revisionsAfter.slice(0, revisionsBefore.length), revisionsBefore);
  const force = revisionsAfter.find((r) => r.kind === "prescription_force");
  assert.equal(force.revision_id, forced.protectedRevisionRef);
  const entry = JSON.parse(force.entry);
  assert.deepEqual([entry.reason, entry.target, entry.entries.map((e) => e.medication)], [reason, { type: "change", id: changeId }, [saved]]);
  assert.ok(revisionsAfter.some((r) => r.kind === "change" && JSON.parse(r.entry).after?.medications?.[0]?.prescribedAt === saved.prescribedAt));
});

test("retention-integration: snapshot restore refuses to drop a saved prescription unless forced, in one recovery transaction", async (t) => {
  const { temp, backups, snapshotId, saved } = await visitWithSavedPrescription(t);
  const snapshotsBefore = (await readdir(path.join(path.dirname(temp.patientsPath), "backups"))).length;
  await assert.rejects(backups.restoreSnapshot(snapshotId), (error) =>
    error.code === "PRESCRIPTION_RETENTION" && /snapshot/.test(error.message) && /--force-prescription/.test(error.message));
  assert.deepEqual((await temp.store.listVisits())[0].medications, [saved]);
  assert.equal((await readdir(path.join(path.dirname(temp.patientsPath), "backups"))).length, snapshotsBefore);

  await backups.restoreSnapshot(snapshotId, { forcePrescription: { reason: "Restoring the pre-incident state" } });
  assert.deepEqual((await temp.store.listVisits())[0].medications, []);
  const events = await temp.store.listAuditEvents({ limit: 1000 });
  const forced = events.find((e) => e.action === PRESCRIPTION_FORCE_ACTION);
  assert.deepEqual([forced.target, forced.metadata.count], [{ type: "snapshot", id: snapshotId }, 1]);
  const restoreEvent = events.find((e) => e.action === "storage.restore");
  assert.equal(restoreEvent.requestId, forced.requestId);
  // The restore revision keeps the whole replaced state, so the removed entry stays in protected history.
  const restoreRevision = revisionRows(temp).find((r) => r.kind === "restore");
  assert.deepEqual(JSON.parse(restoreRevision.entry).before.visits[0].medications, [saved]);

  // A restore that keeps every saved entry needs no force.
  const keep = (await backups.listSnapshots()).find((s) => s.trigger === "before-restore");
  await backups.restoreSnapshot(keep.id);
  assert.deepEqual((await temp.store.listVisits())[0].medications, [saved]);
});
