// #18 INTEGRATION tests across REAL boundaries: the pinned local S3-compatible Object Lock provider
// (Versity gateway container, separate IAM identities), the real node:sqlite clinic authority, real child
// processes for crash windows and a real loopback HTTP alert webhook. Run with `npm run test:archive`.
// The provider is a development fixture on this host: it proves adapter semantics, NOT production immutability.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  ListObjectsV2Command, ListObjectVersionsCommand, DeleteObjectCommand, PutObjectRetentionCommand, PutObjectLegalHoldCommand,
  PutObjectLockConfigurationCommand, PutBucketPolicyCommand, GetObjectCommand, PutObjectCommand,
} from "@aws-sdk/client-s3";
import {
  fixture, credentials, rawClient, docker, provisionBuckets, syntheticPolicy, seedClinic, tempDir, alertReceiver, openStore,
} from "./helpers.js";
import { validatePolicy } from "../../lib/archive/policy.js";
import { createWriterTransport, createOperatorTransport, createHoldTransport, createDispositionTransport } from "../../lib/archive/s3Transport.js";
import { createSigner, generateSigningKeyPair } from "../../lib/archive/signing.js";
import { createAlertSink } from "../../lib/archive/alerts.js";
import { runArchiveCycle, archiveHealth } from "../../lib/archive/delivery.js";
import { verifyArchive } from "../../lib/archive/verify.js";
import { applyLegalHold, executeDisposition } from "../../lib/archive/holds.js";

const CRASH_CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers", "crash-child.js");
const keys = generateSigningKeyPair();
const signer = createSigner({ privateKeyPem: keys.privateKeyPem, keyId: "synthetic-test-key" });

async function setup(t, { classes = ["clinical", "security"], patients = 5, security = 1, policyOverrides = {}, alerts } = {}) {
  fixture();
  const buckets = await provisionBuckets(classes);
  const policy = validatePolicy(syntheticPolicy(buckets, policyOverrides));
  const source = await seedClinic(t, { patients, security });
  const checkpointDir = await tempDir(t, "vet-archive-ckpt-");
  const writer = createWriterTransport({ policy, credentials: credentials("writer"), requestTimeoutMs: 2000 });
  const operator = createOperatorTransport({ policy, credentials: credentials("verifier"), requestTimeoutMs: 5000 });
  const alertSink = createAlertSink(alerts ?? {});
  const cycle = async (extra = {}) => {
    const store = openStore(source.directory);
    try {
      return await runArchiveCycle({ store, policy, clinicId: "north", writer, checkpointDir, signer, alerts: alertSink, nodeEnv: "test", ...extra });
    } finally { await store.close(); }
  };
  return { buckets, policy, source, checkpointDir, writer, operator, alertSink, cycle };
}

const versionsOf = async (bucket) => {
  const client = rawClient("verifier");
  try { return await client.send(new ListObjectVersionsCommand({ Bucket: bucket })); } finally { client.destroy(); }
};

async function expectDenied(promise, label) {
  await assert.rejects(promise, (error) => {
    assert.equal(error?.$metadata?.httpStatusCode, 403, `${label}: expected 403, got ${error?.name}`);
    return true;
  }, label);
}

test("archive-provider: writer and verifier identities are denied every mutation outside their role and compliance locks deny root deletes", async (t) => {
  const { buckets, cycle } = await setup(t, { classes: ["clinical"], security: 0, patients: 2 });
  const result = await cycle();
  assert.equal(result.status, "ok");
  const bucket = buckets.clinical;
  const listed = await versionsOf(bucket);
  const [{ Key: key, VersionId: versionId }] = listed.Versions;

  const writer = rawClient("writer");
  const verifier = rawClient("verifier");
  const root = rawClient("root");
  t.after(() => { writer.destroy(); verifier.destroy(); root.destroy(); });
  await expectDenied(writer.send(new ListObjectsV2Command({ Bucket: bucket })), "writer list");
  await expectDenied(writer.send(new ListObjectVersionsCommand({ Bucket: bucket })), "writer list versions");
  await expectDenied(writer.send(new GetObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId })), "writer read exact version");
  await expectDenied(writer.send(new GetObjectCommand({ Bucket: bucket, Key: key })), "writer read latest (no read-back capability)");
  await expectDenied(writer.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })), "writer delete (marker)");
  await expectDenied(writer.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId })), "writer delete version");
  await expectDenied(writer.send(new PutObjectRetentionCommand({ Bucket: bucket, Key: key, VersionId: versionId, Retention: { Mode: "COMPLIANCE", RetainUntilDate: new Date(Date.now() + 1000) } })), "writer shorten retention");
  await expectDenied(writer.send(new PutObjectLegalHoldCommand({ Bucket: bucket, Key: key, VersionId: versionId, LegalHold: { Status: "ON" } })), "writer legal hold");
  await expectDenied(writer.send(new PutObjectLockConfigurationCommand({ Bucket: bucket, ObjectLockConfiguration: { ObjectLockEnabled: "Enabled", Rule: { DefaultRetention: { Mode: "GOVERNANCE", Days: 1 } } } })), "writer lock config");
  await expectDenied(writer.send(new PutBucketPolicyCommand({ Bucket: bucket, Policy: "{}" })), "writer bucket policy");
  await expectDenied(verifier.send(new PutObjectCommand({ Bucket: bucket, Key: `${key}.x`, Body: "x" })), "verifier put");
  await expectDenied(verifier.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId })), "verifier delete version");
  // Even the provider administrator cannot delete or shorten a COMPLIANCE-locked version.
  await expectDenied(root.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, VersionId: versionId })), "root delete locked version");
  await expectDenied(root.send(new PutObjectRetentionCommand({ Bucket: bucket, Key: key, VersionId: versionId, Retention: { Mode: "COMPLIANCE", RetainUntilDate: new Date(Date.now() + 1000) } })), "root shorten retention");
  // The transport only exposes its role's capabilities.
  const writerTransport = createWriterTransport({ policy: validatePolicy(syntheticPolicy(buckets)), credentials: credentials("writer") });
  assert.deepEqual(Object.keys(writerTransport).sort(), ["appendIfAbsent", "close", "role"]);
  writerTransport.close();
  // Retention reported by the operator identity matches the synthetic test policy.
  const operator = createOperatorTransport({ policy: validatePolicy(syntheticPolicy(buckets)), credentials: credentials("verifier") });
  const lock = await operator.verifyLock("clinical");
  operator.close();
  assert.deepEqual(lock, { enabled: true, mode: "COMPLIANCE", days: 1, versioning: "Enabled" });
});

// Imported lazily so this file still loads (and the other tests report real failures) before reconcile.js exists.
const reconcileWith = async (ctx, extra = {}) => (await import("../../lib/archive/reconcile.js")).reconcileArchive({
  operator: ctx.operator, store: openStore(ctx.source.directory), closeStore: true, policy: ctx.policy, publicKeyPem: keys.publicKeyPem, clinicId: "north",
  checkpointDir: ctx.checkpointDir, alerts: ctx.alertSink, nodeEnv: "test", ...extra,
});

function crashChild(ctx, crashAt) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [CRASH_CHILD, JSON.stringify({ policy: ctx.policy, dataDir: ctx.source.directory, checkpointDir: ctx.checkpointDir, privateKeyPem: keys.privateKeyPem, crashAt })],
      { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let stderr = "";
    proc.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    proc.on("close", (code, signal) => resolve({ code, signal, stderr }));
  });
}

async function appendPatients(directory, count, prefix) {
  const store = openStore(directory);
  for (let i = 1; i <= count; i += 1) {
    await store.upsertPatient({ name: `${prefix}${i}`, species: "dog" }, { actor: { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" }, source: "test", requestId: `${prefix}-${i}` });
  }
  const events = await store.listAuditEvents({ limit: 10000 });
  await store.close();
  return events;
}

const readCheckpointFile = async (dir) => JSON.parse(await readFile(path.join(dir, "north.checkpoint.json"), "utf8"));

test("archive-provider: an existing key halts the PutObject-only writer for operator reconciliation, which acknowledges identical evidence and quarantines a conflicting object", async (t) => {
  const receiver = await alertReceiver(t);
  const ctx = await setup(t, { classes: ["clinical", "security"], patients: 6, security: 2, alerts: { webhookUrl: receiver.url } });
  const { buckets, policy, source, checkpointDir, cycle, operator } = ctx;
  const first = await cycle();
  assert.equal(first.status, "ok");
  assert.equal(first.lastSequence, source.events.at(-1).sequence);
  assert.equal(first.archivedEvents, source.events.length);
  const before = (await versionsOf(buckets.clinical)).Versions.length;

  // Lose the checkpoint entirely. The writer cannot read, so it must NOT trust that an existing key is its own batch.
  const { rm } = await import("node:fs/promises");
  await rm(path.join(checkpointDir, "north.checkpoint.json"));
  const halted = await cycle();
  assert.equal(halted.status, "reconcile_required");
  assert.equal(halted.lastSequence, 0, "no progress without operator evidence");
  assert.equal((await versionsOf(buckets.clinical)).Versions.length, before, "no overwrite, no new version");
  assert.ok(receiver.received.some((entry) => entry.body.alert === "archive_reconcile_required"));
  const again = await cycle();
  assert.equal(again.status, "reconcile_required", "the runtime keeps waiting; it never retries past the uncertainty");
  // The separate operator identity compares exact versions/hashes/signatures with the source and rebuilds the checkpoint.
  const reconciled = await reconcileWith(ctx);
  assert.equal(reconciled.status, "reconciled");
  assert.equal(reconciled.lastSequence, first.lastSequence);
  const resumed = await cycle();
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.archivedBatches, 0);
  assert.equal((await versionsOf(buckets.clinical)).Versions.length, before);
  assert.equal((await readCheckpointFile(checkpointDir)).receipts.at(-1).method, "operator_reconcile");

  // A foreign object planted at the NEXT deterministic key: the writer halts, reconciliation quarantines, nothing is overwritten.
  const late = (await appendPatients(source.directory, 1, "SyntheticLate")).filter((e) => e.sequence > first.lastSequence);
  const nextIndex = (await readCheckpointFile(checkpointDir)).classes.clinical.nextBatchIndex;
  const { batchKey } = await import("../../lib/archive/batch.js");
  const key = batchKey({ prefix: policy.target.prefix, clinicId: "north", archiveClass: "clinical", batchIndex: nextIndex, firstSequence: late[0].sequence, lastSequence: late.at(-1).sequence });
  const root = rawClient("root");
  await root.send(new PutObjectCommand({ Bucket: buckets.clinical, Key: key, Body: "{\"planted\":true}" }));
  root.destroy();
  assert.equal((await cycle()).status, "reconcile_required");
  const conflict = await reconcileWith(ctx);
  assert.equal(conflict.status, "quarantined");
  assert.equal(conflict.code, "archive_verify_failed");
  assert.equal((await readCheckpointFile(checkpointDir)).lastSequence, first.lastSequence, "checkpoint never advances past a conflict");
  assert.equal((await versionsOf(buckets.clinical)).Versions.filter((v) => v.Key === key).length, 1, "no overwrite/new version on conflict");
  assert.ok(receiver.received.some((entry) => entry.body.alert === "archive_integrity_conflict"), "conflict alert delivered to the real webhook");
  assert.doesNotMatch(JSON.stringify(receiver.received), /SyntheticLate|SyntheticPet|555-0100|SECRET|secret/i);
  const health = await archiveHealth({ store: openStore(source.directory), checkpointDir, clinicId: "north", now: Date.now(), closeStore: true });
  assert.equal(health.status, "quarantined");
  assert.equal(health.pendingEvents, late.length);
  const report = await verifyArchive({ operator, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north" });
  operator.close();
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.code === "manifest_unreadable" && p.key === key));
});

test("archive-provider: a crash after provider ACK and before checkpoint needs operator reconciliation and creates no duplicate versions", async (t) => {
  const ctx = await setup(t, { classes: ["clinical"], patients: 6, security: 0 });
  const { buckets, policy, source, checkpointDir, cycle } = ctx;
  const crashed = await crashChild(ctx, "after-ack");
  assert.equal(crashed.signal, "SIGKILL", `child should die after the first ACK: ${crashed.stderr}`);
  assert.equal((await versionsOf(buckets.clinical)).Versions.length, 1, "first batch durably acknowledged by the provider");
  const stale = await readCheckpointFile(checkpointDir);
  assert.equal(stale.lastSequence, 0, "checkpoint did not advance before the crash");
  assert.equal(stale.pending.state, "prepared", "the exact intent was persisted before the send");

  // Restart (stale lock reclaimed): the identical intent is resent, the provider refuses (412) and the writer waits.
  assert.equal((await cycle()).status, "reconcile_required");
  assert.equal((await reconcileWith(ctx)).status, "reconciled");
  const resumed = await cycle();
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.lastSequence, source.events.at(-1).sequence);
  const after = await versionsOf(buckets.clinical);
  const keysSeen = after.Versions.map((v) => v.Key);
  assert.equal(new Set(keysSeen).size, keysSeen.length, "exactly one version per key");
  assert.equal(after.Versions.length, Math.ceil(source.events.length / policy.batching.maxEvents));
});

test("archive-provider: a persisted batch intent is replayed verbatim after SIGKILL even when new same-class source events arrive", async (t) => {
  // maxEvents 4 with 3 source events leaves room for new events to change a REBUILT batch's composition and key.
  const ctx = await setup(t, { classes: ["clinical"], patients: 2, security: 0 });
  const { buckets, policy, source, checkpointDir, cycle, operator } = ctx;
  assert.ok(source.events.length < policy.batching.maxEvents);

  // Phase A: SIGKILL right after the provider ACK, then several new same-class events arrive before restart.
  const afterAck = await crashChild(ctx, "after-ack");
  assert.equal(afterAck.signal, "SIGKILL", afterAck.stderr);
  const firstKey = (await versionsOf(buckets.clinical)).Versions.map((v) => v.Key);
  assert.equal(firstKey.length, 1);
  await appendPatients(source.directory, 3, "SyntheticNewA");
  const restart = await cycle();
  assert.equal(restart.status, "reconcile_required", "uncertain ACK: the identical intent is resent and refused, never rebuilt with new events");
  assert.deepEqual((await versionsOf(buckets.clinical)).Versions.map((v) => v.Key), firstKey, "no second object re-covering the same events");
  assert.equal((await reconcileWith(ctx)).status, "reconciled");
  assert.equal((await cycle()).status, "ok");

  // Phase B: SIGKILL after the intent is persisted but BEFORE the send, then a new event arrives.
  await appendPatients(source.directory, 2, "SyntheticNewB");
  const beforeSend = await crashChild(ctx, "before-send");
  assert.equal(beforeSend.signal, "SIGKILL", beforeSend.stderr);
  const intent = (await readCheckpointFile(checkpointDir)).pending;
  assert.equal(intent.state, "prepared");
  await appendPatients(source.directory, 1, "SyntheticNewC");
  const resumed = await cycle();
  assert.equal(resumed.status, "ok");
  assert.equal(resumed.resentIntents, 1);
  const keysSeen = (await versionsOf(buckets.clinical)).Versions.map((v) => v.Key);
  assert.ok(keysSeen.includes(intent.key), "the ORIGINAL intent key/composition was sent, not a rebuilt one");
  assert.equal(new Set(keysSeen).size, keysSeen.length, "exactly one version per key");

  const reader = openStore(source.directory);
  const all = await reader.listAuditEvents({ limit: 10000 });
  await reader.close();
  const report = await verifyArchive({ operator, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north" });
  operator.close();
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.eventIds, all.map((e) => e.eventId), "every source event exactly once, in order");
  assert.equal(new Set(report.eventIds).size, report.eventIds.length, "no duplicate event IDs across objects");
});

test("archive-provider: an outage keeps source authority, reports backlog age and delivers an alert, then catches up", async (t) => {
  const receiver = await alertReceiver(t);
  const ctx = await setup(t, { classes: ["clinical", "security"], patients: 3, security: 1, alerts: { webhookUrl: receiver.url } });
  const { source, checkpointDir, cycle, buckets } = ctx;
  const { container } = fixture();
  assert.equal(docker("pause", container).status, 0);
  let paused = true;
  t.after(() => { if (paused) docker("unpause", container); });
  const started = Date.now();
  const outage = await cycle();
  assert.equal(outage.status, "failed");
  assert.equal(outage.attempts, 2, "finite retries from the policy");
  assert.ok(Date.now() - started < 20000, "bounded by request timeout x attempts");
  assert.equal(outage.lastSequence, 0);
  // Source authority is untouched and still writable during the outage.
  const store = openStore(source.directory);
  await store.upsertPatient({ name: "SyntheticDuringOutage", species: "cat" }, { actor: { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" }, source: "test", requestId: "outage-1" });
  assert.equal((await store.getAuditHealth()).status, "ok");
  await store.close();
  await new Promise((resolve) => setTimeout(resolve, 250));
  const health = await archiveHealth({ store: openStore(source.directory), checkpointDir, clinicId: "north", now: Date.now(), alertAfterMs: 200, closeStore: true });
  assert.equal(health.status, "lagging");
  assert.equal(health.pendingEvents, source.events.length + 1);
  assert.ok(health.oldestPendingAgeMs >= 200);
  assert.equal(health.consecutiveFailures, 1);
  assert.equal(health.lastFailureCode, "ARCHIVE_UNAVAILABLE");
  const failedAlert = receiver.received.find((entry) => entry.body.alert === "archive_append_failed");
  assert.ok(failedAlert, "append failure alert delivered");
  assert.equal(failedAlert.body.clinicId, "north");
  assert.doesNotMatch(JSON.stringify(failedAlert.body), /SECRET|secret|AccessKey|SyntheticPet/i);
  const backlogAlert = receiver.received.find((entry) => entry.body.alert === "archive_backlog");
  assert.ok(backlogAlert && backlogAlert.body.details.pendingEvents >= 1, "backlog alert delivered");

  assert.equal(docker("unpause", container).status, 0);
  paused = false;
  // A request that timed out while the provider was paused may still be processed after unpause: the outcome is
  // UNCERTAIN. The runtime resends the identical persisted intent; if the key now exists it waits for the operator.
  let recovered = await cycle();
  t.diagnostic(`outage recovery path: ${recovered.status === "reconcile_required" ? "uncertain outcome -> operator reconcile" : "resend created"}`);
  if (recovered.status === "reconcile_required") {
    assert.equal((await reconcileWith(ctx)).status, "reconciled");
    recovered = await cycle();
  }
  assert.equal(recovered.status, "ok");
  const caughtUp = await archiveHealth({ store: openStore(source.directory), checkpointDir, clinicId: "north", now: Date.now(), closeStore: true });
  assert.equal(caughtUp.lastAcknowledgedSequence, source.events.length + 1);
  for (const bucket of Object.values(buckets)) {
    const keysSeen = ((await versionsOf(bucket)).Versions ?? []).map((v) => v.Key);
    assert.equal(new Set(keysSeen).size, keysSeen.length, "no duplicate versions after an uncertain outage");
  }
  const healthy = await archiveHealth({ store: openStore(source.directory), checkpointDir, clinicId: "north", now: Date.now(), alertAfterMs: 200, closeStore: true });
  assert.deepEqual([healthy.status, healthy.pendingEvents, healthy.consecutiveFailures], ["ok", 0, 0]);
  assert.ok((await versionsOf(buckets.security)).Versions.length >= 1);
});

test("archive-provider: a store bound to another clinic or a copied foreign-clinic event is refused generically", async (t) => {
  const receiver = await alertReceiver(t);
  const { source, policy, writer, checkpointDir, buckets } = await setup(t, { classes: ["clinical"], patients: 2, security: 0, alerts: { webhookUrl: receiver.url } });
  const alerts = createAlertSink({ webhookUrl: receiver.url });
  // Configured for another clinic: refused before any read of events or write to the target.
  const store = openStore(source.directory);
  const wrong = await runArchiveCycle({ store, policy, clinicId: "south", writer, checkpointDir, signer, alerts, nodeEnv: "test" });
  await store.close();
  assert.equal(wrong.status, "refused");
  assert.equal(wrong.code, "ARCHIVE_CLINIC_MISMATCH");
  assert.doesNotMatch(wrong.message, /north|south/);
  assert.equal((await versionsOf(buckets.clinical)).Versions?.length ?? 0, 0);

  // A row copied from another clinic into this authority stops delivery at that sequence.
  const db = new DatabaseSync(path.join(source.directory, "vetscribe.sqlite"));
  const row = db.prepare("SELECT event FROM audit_events ORDER BY sequence LIMIT 1").get();
  const foreign = { ...JSON.parse(row.event), eventId: "foreign-0001", clinicId: "south", requestId: "foreign-req" };
  db.prepare("INSERT INTO audit_events (event_id, request_id, action, fingerprint, event) VALUES (?, ?, ?, ?, ?)").run(foreign.eventId, foreign.requestId, foreign.action, "x", JSON.stringify(foreign));
  db.close();
  const store2 = openStore(source.directory);
  const result = await runArchiveCycle({ store: store2, policy, clinicId: "north", writer, checkpointDir, signer, alerts, nodeEnv: "test" });
  await store2.close();
  assert.equal(result.status, "halted");
  assert.equal(result.code, "ARCHIVE_CLINIC_MISMATCH");
  assert.equal(result.lastSequence, source.events.at(-1).sequence, "valid prefix archived, foreign row never");
  assert.ok(receiver.received.some((entry) => entry.body.alert === "archive_clinic_mismatch"));
  const client = rawClient("verifier");
  const bodies = [];
  for (const version of (await client.send(new ListObjectVersionsCommand({ Bucket: buckets.clinical }))).Versions) {
    bodies.push(await (await client.send(new GetObjectCommand({ Bucket: buckets.clinical, Key: version.Key, VersionId: version.VersionId }))).Body.transformToString());
  }
  client.destroy();
  assert.doesNotMatch(bodies.join("\n"), /foreign-0001|"south"/);
});

test("archive-provider: version-aware verification flags new versions and delete markers and still reads the original", async (t) => {
  const { buckets, policy, operator, cycle, source } = await setup(t, { classes: ["clinical", "security"], patients: 5, security: 1 });
  assert.equal((await cycle()).status, "ok");
  const clean = await verifyArchive({ operator, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north" });
  assert.deepEqual(clean.problems, []);
  assert.equal(clean.ok, true);
  assert.equal(clean.eventCount, source.events.length);
  assert.deepEqual(clean.eventIds, source.events.map((e) => e.eventId));

  // An administrator (or a writer without a conditional header) can add a NEW version and a delete marker; neither can
  // remove the locked original. Verification must notice both and keep validating the original version.
  const listed = await versionsOf(buckets.clinical);
  const target = listed.Versions[0];
  const root = rawClient("root");
  const original = await (await root.send(new GetObjectCommand({ Bucket: buckets.clinical, Key: target.Key, VersionId: target.VersionId }))).Body.transformToString();
  const forged = JSON.parse(original);
  forged.events[0].record.action = "patient.delete";
  await root.send(new PutObjectCommand({ Bucket: buckets.clinical, Key: target.Key, Body: JSON.stringify(forged) }));
  await root.send(new DeleteObjectCommand({ Bucket: buckets.clinical, Key: listed.Versions[1].Key }));
  root.destroy();
  const report = await verifyArchive({ operator, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north" });
  operator.close();
  assert.equal(report.ok, false);
  const codes = report.problems.map((p) => `${p.code}:${p.key}`);
  assert.ok(codes.includes(`extra_version:${target.Key}`), codes.join(","));
  assert.ok(codes.includes(`delete_marker:${listed.Versions[1].Key}`), codes.join(","));
  // The original (oldest) versions still verify: no event is missing or altered in the evidence that counts.
  assert.equal(report.eventCount, source.events.length);
  assert.deepEqual(report.gaps, []);
  assert.ok(!report.problems.some((p) => ["event_hash_mismatch", "signature_invalid", "chain_mismatch"].includes(p.code)));
});

test("archive-provider: legal holds and disposition follow approved synthetic cases and provider locks", async (t) => {
  const { buckets, policy, operator, cycle } = await setup(t, { classes: ["clinical"], patients: 4, security: 0 });
  assert.equal((await cycle()).status, "ok");
  const [locked] = (await versionsOf(buckets.clinical)).Versions;
  const approvals = [{ by: "synthetic-owner", role: "compliance_owner" }, { by: "synthetic-security", role: "security_operator" }];
  const hold = createHoldTransport({ policy, credentials: credentials("hold") });
  const holdCase = { caseId: "SYN-HOLD-1", synthetic: true, reason: "investigation", approvals, objects: [{ archiveClass: "clinical", key: locked.Key, versionId: locked.VersionId }] };
  assert.deepEqual(await applyLegalHold({ hold, policy, holdCase, status: "ON", clinicId: "north" }), { caseId: "SYN-HOLD-1", status: "ON", applied: 1 });
  assert.equal((await operator.readVersion({ archiveClass: "clinical", key: locked.Key, versionId: locked.VersionId })).legalHold, "ON");
  // The writer identity cannot release it.
  const writer = rawClient("writer");
  await expectDenied(writer.send(new PutObjectLegalHoldCommand({ Bucket: buckets.clinical, Key: locked.Key, VersionId: locked.VersionId, LegalHold: { Status: "OFF" } })), "writer releases hold");
  writer.destroy();

  // Disposition: unexpired retention and active holds are refused by the tool; the provider refuses direct deletes too.
  const disposer = createDispositionTransport({ policy, credentials: credentials("disposer") });
  const manifest = { manifestId: "SYN-DISP-1", synthetic: true, approvals, objects: [{ archiveClass: "clinical", key: locked.Key, versionId: locked.VersionId }] };
  const refused = await executeDisposition({ operator, disposer, policy, manifest, now: Date.now(), clinicId: "north" });
  assert.deepEqual(refused.refused.map((r) => r.code), ["held"]);
  assert.deepEqual(refused.deleted, []);
  await applyLegalHold({ hold, policy, holdCase, status: "OFF", clinicId: "north" });
  const stillLocked = await executeDisposition({ operator, disposer, policy, manifest, now: Date.now(), clinicId: "north" });
  assert.deepEqual(stillLocked.refused.map((r) => r.code), ["retention_active"]);
  await assert.rejects(disposer.deleteVersion({ archiveClass: "clinical", key: locked.Key, versionId: locked.VersionId }), { code: "ARCHIVE_DENIED" });

  // A separate synthetic bucket with a per-object COMPLIANCE retain-until a few seconds ahead proves expired disposition.
  const short = await provisionBuckets(["expiring"], { retentionDays: null });
  // Cycle 3 Claude review: disposition may only name the clinic's own archive keys, so the synthetic object uses one.
  const EXPIRING_KEY = "vetscribe-audit-test/clinics/north/expiring/batches/000000000000-000000000000001-000000000000001.json";
  const shortPolicy = validatePolicy(syntheticPolicy({ ...buckets, expiring: short.expiring }));
  const root = rawClient("root");
  const put = await root.send(new PutObjectCommand({ Bucket: short.expiring, Key: EXPIRING_KEY, Body: "{}", ObjectLockMode: "COMPLIANCE", ObjectLockRetainUntilDate: new Date(Date.now() + 3000) }));
  root.destroy();
  const shortOperator = createOperatorTransport({ policy: shortPolicy, credentials: credentials("verifier") });
  const shortDisposer = createDispositionTransport({ policy: shortPolicy, credentials: credentials("disposer") });
  const expiringManifest = { manifestId: "SYN-DISP-2", synthetic: true, approvals, objects: [{ archiveClass: "expiring", key: EXPIRING_KEY, versionId: put.VersionId }] };
  assert.deepEqual((await executeDisposition({ operator: shortOperator, disposer: shortDisposer, policy: shortPolicy, manifest: expiringManifest, now: Date.now(), clinicId: "north" })).refused.map((r) => r.code), ["retention_active"]);
  await new Promise((resolve) => setTimeout(resolve, 3500));
  const certificate = await executeDisposition({ operator: shortOperator, disposer: shortDisposer, policy: shortPolicy, manifest: expiringManifest, now: Date.now(), clinicId: "north" });
  assert.deepEqual(certificate.deleted.map((d) => d.versionId), [put.VersionId]);
  assert.equal(certificate.policyVersion, "synthetic-test-1");
  assert.deepEqual(certificate.approvals.map((a) => a.by), ["synthetic-owner", "synthetic-security"]);
  assert.equal((await versionsOf(short.expiring)).Versions?.length ?? 0, 0);
  for (const transport of [hold, disposer, operator, shortOperator, shortDisposer]) transport.close();
});
