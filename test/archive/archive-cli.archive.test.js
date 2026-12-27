// #18 END-TO-END tests through the normal operator entry point (`node scripts/archive.js`), against the real
// node:sqlite clinic authority and the pinned local Object Lock provider. Run with `npm run test:archive`.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { readFile, rm, writeFile, mkdir, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { ListObjectVersionsCommand } from "@aws-sdk/client-s3";
import { fixture, credentials, credentialEnv, rawClient, provisionBuckets, syntheticPolicy, seedClinic, tempDir, openStore, staff } from "./helpers.js";
import { generateSigningKeyPair } from "../../lib/archive/signing.js";
import { importLegacyFixture } from "../helpers/legacyJson.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "scripts", "archive.js");
const DRAFT = path.join(ROOT, "test", "fixtures", "archive", "draft-policy.json");

async function cli(args, { env = process.env } = {}) {
  const proc = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  proc.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [code] = await once(proc, "close");
  const lines = stdout.trim().split("\n").filter(Boolean);
  let json = null;
  try { json = lines.length ? JSON.parse(lines.at(-1)) : null; } catch { json = null; }
  return { code, stdout, stderr, json };
}

async function operatorSetup(t, { policyOverrides = {}, policyFile, classes = ["clinical", "security"], alertFile = true, source: provided } = {}) {
  fixture();
  const buckets = await provisionBuckets(classes);
  const work = await tempDir(t, "vet-archive-e2e-");
  const source = provided ?? await seedClinic(t, { patients: 6, security: 2 });
  const keys = generateSigningKeyPair();
  await writeFile(path.join(work, "signing.key.pem"), keys.privateKeyPem, { mode: 0o600 });
  await writeFile(path.join(work, "signing.pub.pem"), keys.publicKeyPem);
  const policyPath = policyFile ?? path.join(work, "policy.json");
  if (!policyFile) await writeFile(policyPath, JSON.stringify(syntheticPolicy(buckets, policyOverrides), null, 2));
  const config = {
    configFormat: 1,
    clinicId: "north",
    dataDir: source.directory,
    checkpointDir: path.join(work, "checkpoint"),
    policyFile: policyPath,
    signing: { keyId: "synthetic-e2e-key", privateKeyFile: path.join(work, "signing.key.pem"), publicKeyFile: path.join(work, "signing.pub.pem") },
    identities: { writer: credentialEnv("writer"), operator: credentialEnv("verifier"), hold: credentialEnv("hold"), disposer: credentialEnv("disposer") },
    requestTimeoutMs: 2000,
    alerts: alertFile ? { file: path.join(work, "alerts.jsonl") } : {},
  };
  const configPath = path.join(work, "archive.config.json");
  await writeFile(configPath, JSON.stringify(config, null, 2));
  return { buckets, work, source, config, configPath };
}

const versionCount = async (bucket) => {
  const client = rawClient("verifier");
  try { return (await client.send(new ListObjectVersionsCommand({ Bucket: bucket }))).Versions?.length ?? 0; } finally { client.destroy(); }
};

test("archive-cli: operator archives, verifies and restores into isolated storage after the source is removed", async (t) => {
  const { configPath, config, source, work, buckets } = await operatorSetup(t);
  const expectedIds = source.events.map((e) => e.eventId);

  const check = await cli(["policy-check", "--config", configPath]);
  assert.equal(check.code, 0, check.stderr);
  assert.equal(check.json.status, "test");

  const run = await cli(["run", "--config", configPath]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.json.status, "ok");
  assert.equal(run.json.archivedEvents, expectedIds.length);
  assert.equal(run.json.lastSequence, source.events.at(-1).sequence);

  const health = await cli(["health", "--config", configPath]);
  assert.equal(health.code, 0, health.stderr);
  assert.deepEqual([health.json.status, health.json.pendingEvents, health.json.lastAcknowledgedSequence], ["ok", 0, source.events.at(-1).sequence]);

  const verify = await cli(["verify", "--config", configPath]);
  assert.equal(verify.code, 0, verify.stderr);
  assert.equal(verify.json.ok, true);
  assert.equal(verify.json.eventCount, expectedIds.length);
  assert.ok(await versionCount(buckets.security) >= 1);

  // Lose the clinic host state entirely: authority volume and archiver checkpoint.
  await rm(config.dataDir, { recursive: true, force: true });
  await rm(config.checkpointDir, { recursive: true, force: true });
  // The restore runs WITHOUT the runtime writer credentials, using only the separate operator identity.
  const env = { ...process.env };
  delete env.ARCHIVE_FIXTURE_WRITER_ACCESS_KEY;
  delete env.ARCHIVE_FIXTURE_WRITER_SECRET_KEY;
  // Never restore over clinic state: the original data directory path is forbidden, as is a non-empty destination.
  const forbidden = await cli(["restore", "--config", configPath, "--to", config.dataDir], { env });
  assert.equal(forbidden.code, 2);
  assert.match(forbidden.stderr, /RESTORE_DESTINATION_FORBIDDEN/);
  await mkdir(path.join(work, "occupied"));
  await writeFile(path.join(work, "occupied", "x"), "x");
  const occupied = await cli(["restore", "--config", configPath, "--to", path.join(work, "occupied")], { env });
  assert.equal(occupied.code, 2);
  assert.match(occupied.stderr, /RESTORE_DESTINATION_FORBIDDEN/);

  const destination = path.join(work, "isolated-restore");
  const restore = await cli(["restore", "--config", configPath, "--to", destination], { env });
  assert.equal(restore.code, 0, restore.stderr);
  assert.equal(restore.json.ok, true);
  assert.equal(restore.json.eventCount, expectedIds.length);
  assert.deepEqual(restore.json.problems, []);
  const report = JSON.parse(await readFile(path.join(destination, "restore-report.json"), "utf8"));
  assert.deepEqual(report.eventIds, expectedIds);
  assert.equal(report.firstSequence, 1);
  assert.equal(report.lastSequence, source.events.at(-1).sequence);
  assert.equal(report.integrity, "verified");
  const db = new DatabaseSync(path.join(destination, "restored-audit.sqlite"), { readOnly: true });
  const rows = db.prepare("SELECT event_id, sequence, archive_class, record FROM archived_events ORDER BY sequence").all();
  db.close();
  assert.deepEqual(rows.map((r) => r.event_id), expectedIds);
  assert.deepEqual(new Set(rows.map((r) => r.archive_class)), new Set(["clinical", "security"]));
  for (const [index, row] of rows.entries()) assert.equal(JSON.parse(row.record).action, source.events[index].action);
  // Clinical values and protected revisions never left the clinic: not in the restored store or report.
  const restoredBytes = (await readFile(path.join(destination, "restored-audit.sqlite"))).toString("latin1") + JSON.stringify(report);
  assert.doesNotMatch(restoredBytes, /SyntheticPet|Synthetic Owner|555-0100|protectedRevisionRef/);
  assert.equal((await stat(destination)).isDirectory(), true);
});

test("archive-cli: draft and test-in-production policies are refused before any object is written", async (t) => {
  const draft = await operatorSetup(t, { policyFile: DRAFT });
  const check = await cli(["policy-check", "--config", draft.configPath]);
  assert.equal(check.code, 2);
  assert.match(check.stderr, /POLICY_DRAFT/);
  const run = await cli(["run", "--config", draft.configPath]);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /POLICY_DRAFT/);
  assert.equal(await versionCount(draft.buckets.clinical), 0);

  const synthetic = await operatorSetup(t);
  const prod = await cli(["run", "--config", synthetic.configPath], { env: { ...process.env, NODE_ENV: "production" } });
  assert.equal(prod.code, 2);
  assert.match(prod.stderr, /POLICY_TEST_IN_PRODUCTION/);
  assert.equal(await versionCount(synthetic.buckets.clinical), 0);
  const alerts = (await readFile(synthetic.config.alerts.file, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(alerts.map((a) => a.alert), ["archive_policy_refused"]);
});

test("archive-cli: an unreachable target exits with backlog status and writes an operator alert without secrets", async (t) => {
  // Port 9 (discard) on loopback is closed: a real connection failure, not a mocked transport.
  const setup = await operatorSetup(t, { policyOverrides: { target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "vetscribe-audit-test" },
    delivery: { maxAttempts: 2, baseDelayMs: 20, maxBatchesPerRun: 10, alertAfterMs: 1 } } });
  const run = await cli(["run", "--config", setup.configPath]);
  assert.equal(run.code, 4, run.stderr);
  assert.equal(run.json.status, "failed");
  assert.match(run.stderr, /ARCHIVE_UNAVAILABLE/);
  const health = await cli(["health", "--config", setup.configPath]);
  assert.equal(health.code, 4);
  assert.equal(health.json.status, "lagging");
  assert.equal(health.json.pendingEvents, setup.source.events.length);
  const alerts = (await readFile(setup.config.alerts.file, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(alerts.some((a) => a.alert === "archive_append_failed" && a.details.code === "ARCHIVE_UNAVAILABLE"));
  assert.ok(alerts.some((a) => a.alert === "archive_backlog" && a.details.pendingEvents === setup.source.events.length));
  const writer = credentials("writer");
  const everything = run.stdout + run.stderr + health.stdout + health.stderr + JSON.stringify(alerts);
  assert.ok(!everything.includes(writer.secretAccessKey) && !everything.includes(writer.accessKeyId), "no credential material");
  assert.doesNotMatch(everything, /SyntheticPet|555-0100|ECONNREFUSED|127\.0\.0\.1:9|\n\s+at /i);
});

// A real clinic volume first opened by the #25 binding guard BEFORE it is bound (storage.migrate has no clinic),
// then bound, used, and given #21 retained-history imports, archived and restored through the normal CLIs.
async function prebindLegacyClinic(t) {
  const directory = await tempDir(t, "vet-archive-prebind-");
  await mkdir(path.join(directory, "backups"), { recursive: true });
  const owner = { name: "Synthetic Owner", phone: "555-0100" };
  await writeFile(path.join(directory, "patients.json"), JSON.stringify([{ id: "p-0001", name: "SyntheticLegacyCat", species: "cat", owner }]));
  await writeFile(path.join(directory, "visits.json"), "[]");
  await writeFile(path.join(directory, "backups", "changes.jsonl"), [
    { id: "arch0001", at: "2026-01-10T08:00:00.000Z", source: "chat", sessionId: "s", actor: staff, type: "patient", recordId: "p-0001", before: null, after: { id: "p-0001", name: "SyntheticLegacyCat", owner } },
    { id: "arch0002", at: "2026-01-11T08:00:00.000Z", source: "ui", sessionId: "s", type: "patient", recordId: "p-0001", before: { id: "p-0001", owner: { phone: "555-0199" } }, after: { id: "p-0001", owner, notes: "synthetic legacy clinical note" } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");
  await importLegacyFixture(directory); // #209: the #15 cutover is the explicit one-time import, before any start
  const store = openStore(directory);
  // Server startup order: the clinic binding guard reads the binding (creating the authority), THEN the volume is bound.
  assert.deepEqual(await store.getClinicBinding(), { markerClinicId: null, authorityClinicId: null, bound: false });
  await store.bindClinic("north");
  await store.upsertPatient({ name: "SyntheticBoundPet", species: "dog" }, { actor: staff, source: "test", requestId: "bound-1" });
  await store.close();
  const imported = await new Promise((resolve) => {
    const proc = spawn(process.execPath, [path.join(ROOT, "scripts", "legacy-history-import.js"), "apply", "--data-dir", directory, "--clinic-id", "north", "--json"], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    proc.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    proc.on("close", (code) => resolve({ code, out }));
  });
  assert.equal(imported.code, 0, "#21 legacy import applied");
  const reader = openStore(directory);
  const events = await reader.listAuditEvents({ limit: 10000 });
  await reader.close();
  return { directory, events };
}

test("archive-cli: a clinic migrated before binding with #21 imported history archives, reconciles, verifies and restores with explicit unbound-legacy provenance", async (t) => {
  const source = await prebindLegacyClinic(t);
  assert.equal(source.events[0].action, "storage.migrate");
  assert.equal(source.events[0].clinicId, null, "pre-binding migration legitimately has no clinic");
  assert.ok(source.events.some((e) => e.provenance?.kind === "legacy_import"), "#21 imported events present");
  const { configPath, config, work } = await operatorSetup(t, { source });
  const expectedIds = source.events.map((e) => e.eventId);

  const run = await cli(["run", "--config", configPath]);
  assert.equal(run.code, 0, run.stderr + run.stdout);
  assert.equal(run.json.archivedEvents, expectedIds.length, "the first null-clinic row no longer halts the whole archive");

  // Lost checkpoint: the PutObject-only runtime halts; the operator CLI reconciles with its own identity.
  // #140: the CLI keeps the checkpoint in the clinic database, so losing it means losing its archive_checkpoints rows.
  const authorityDb = new DatabaseSync(path.join(config.dataDir, "vetscribe.sqlite"));
  try { authorityDb.exec("DELETE FROM archive_checkpoints"); } finally { authorityDb.close(); }
  const halted = await cli(["run", "--config", configPath]);
  assert.equal(halted.code, 3, halted.stderr);
  assert.equal(halted.json.status, "reconcile_required");
  const writerless = { ...process.env };
  delete writerless.ARCHIVE_FIXTURE_WRITER_ACCESS_KEY;
  delete writerless.ARCHIVE_FIXTURE_WRITER_SECRET_KEY;
  const reconcile = await cli(["reconcile", "--config", configPath], { env: writerless });
  assert.equal(reconcile.code, 0, reconcile.stderr);
  assert.equal(reconcile.json.status, "reconciled");
  assert.equal(reconcile.json.lastSequence, source.events.at(-1).sequence);
  const resumed = await cli(["run", "--config", configPath]);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(resumed.json.archivedBatches, 0);

  const verify = await cli(["verify", "--config", configPath], { env: writerless });
  assert.equal(verify.code, 0, verify.stderr + verify.stdout);
  assert.equal(verify.json.eventCount, expectedIds.length);

  await rm(config.dataDir, { recursive: true, force: true });
  const destination = path.join(work, "restored");
  const restore = await cli(["restore", "--config", configPath, "--to", destination], { env: writerless });
  assert.equal(restore.code, 0, restore.stderr);
  const report = JSON.parse(await readFile(path.join(destination, "restore-report.json"), "utf8"));
  assert.deepEqual(report.eventIds, expectedIds);
  // #209 (D1): the new database's zero-count storage.migrate and the explicit import's storage.migrate both precede binding.
  assert.equal(report.unboundLegacyCount, 2);
  const db = new DatabaseSync(path.join(destination, "restored-audit.sqlite"), { readOnly: true });
  const rows = db.prepare("SELECT sequence, event_id, clinic_provenance, record FROM archived_events ORDER BY sequence").all();
  db.close();
  const records = rows.map((row) => JSON.parse(row.record));
  for (const i of [0, 1]) assert.deepEqual([records[i].action, records[i].clinicId, rows[i].clinic_provenance], ["storage.migrate", null, "unbound_legacy"]);
  assert.ok(records.slice(2).every((r) => r.clinicId === "north" && r.clinicProvenance === "bound"), "no other event lost its clinic");
  const importedRecords = records.filter((r) => r.provenance?.kind === "legacy_import");
  assert.ok(importedRecords.length >= 1);
  assert.ok(importedRecords.every((r) => r.timestamp.startsWith("2026-01-1")), "original source time kept; import time only in provenance");
  assert.ok(records.some((r) => r.action === "storage.legacy_import" && r.provenance?.kind === "legacy_import_run"));
  const restoredBytes = (await readFile(path.join(destination, "restored-audit.sqlite"))).toString("latin1") + JSON.stringify(report);
  assert.doesNotMatch(restoredBytes, /SyntheticLegacyCat|SyntheticBoundPet|Synthetic Owner|555-01|synthetic legacy clinical note|protectedRevisionRef/);
});
