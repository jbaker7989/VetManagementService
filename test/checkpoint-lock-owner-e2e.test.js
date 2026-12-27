// #266 e2e: the public archive entry point (runArchiveCycle, lib/archive/delivery.js) with a DIRECTORY checkpoint keeps
// its lane exclusive even when a stale checkpoint handle is released mid-run, and a later cycle reacquires after the
// rightful release and continues from the acknowledged sequence. Real SQLite store, the in-memory WORM writer
// (test/helpers/memoryArchive.js), real signer, real checkpoint directory. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { runArchiveCycle } from "../lib/archive/delivery.js";
import { openCheckpoint, readCheckpoint } from "../lib/archive/checkpoint.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { createMemoryArchive, memoryAlerts } from "./helpers/memoryArchive.js";
import { prescriptionStore } from "./helpers/retention.js";

const FIVE_YEARS = 1827;
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The synthetic policy of test/retention-integration.test.js (audit classes plus the retained classes it requires).
function policyFor() {
  return validatePolicy({
    policyFormat: 1, policyVersion: "synthetic-266-1", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      "agent-messages": { bucket: "t-agent-messages", retention: { mode: "COMPLIANCE", days: FIVE_YEARS } },
      "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: FIVE_YEARS } },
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

async function messages(store, count, from = 1) {
  for (let i = from; i < from + count; i += 1) {
    await store.appendAgentMessage({
      conversationId: "conv-266", fromAgent: i % 2 ? "clinic" : "rx-recommendation", toAgent: i % 2 ? "rx-recommendation" : "clinic",
      kind: i % 2 ? "request" : "response", content: `Synthetic agent message ${i}`, initiator: staff,
    }, { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
  }
}

async function archiveClinic(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  await messages(temp.store, 4);
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-266-e2e-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  const policy = policyFor();
  const { privateKeyPem } = generateSigningKeyPair();
  const archive = createMemoryArchive(policy);
  const alerts = memoryAlerts();
  const base = { store: temp.store, policy, clinicId: "north", writer: archive.writer, signer: createSigner({ privateKeyPem, keyId: "e2e-266" }), alerts: alerts.sink, nodeEnv: "test", checkpointDir };
  return { store: temp.store, checkpointDir, archive, alerts, base, lock: path.join(checkpointDir, "north.lock") };
}

// A beforeSend hook that pauses the FIRST send until resume() and records the lock record held during each send.
function pausingHook(lock) {
  let resume;
  const gate = new Promise((resolve) => { resume = resolve; });
  let paused;
  const reached = new Promise((resolve) => { paused = resolve; });
  const seen = [];
  return {
    reached, resume: () => resume(), seen,
    async beforeSend() {
      seen.push(existsSync(lock) ? readFileSync(lock, "utf8") : null);
      if (seen.length === 1) { paused(); await gate; }
    },
  };
}

test("266 e2e (AC3/AC7): a stale checkpoint handle released during a running archive cycle does not let a concurrent cycle in", async (t) => {
  const { checkpointDir, archive, alerts, base, lock, store } = await archiveClinic(t);
  const stale = await openCheckpoint(checkpointDir, { clinicId: "north" });
  await stale.release();

  const hook = pausingHook(lock);
  const runA = runArchiveCycle({ ...base, hooks: { beforeSend: hook.beforeSend } });
  await hook.reached; // A holds the lane's lock and is about to send its first batch
  const held = readFileSync(lock, "utf8");
  await stale.release(); // the stale handle releases again while A holds

  assert.equal(existsSync(lock), true, "A's lock survives the stale release");
  assert.equal(readFileSync(lock, "utf8"), held, "A's lock record is byte-for-byte unchanged");
  const runB = await runArchiveCycle(base);
  assert.equal(runB.status, "failed", JSON.stringify(runB));
  assert.equal(runB.code, "ARCHIVE_LOCKED");
  assert.equal(runB.archivedBatches, 0);
  assert.deepEqual(alerts.received.map((alert) => [alert.alert, alert.details.code]), [["archive_append_failed", "ARCHIVE_LOCKED"]], "B reports one lock refusal");
  assert.equal(archive.puts.length, 0, "B sent nothing while A held the lane");

  hook.resume();
  const resultA = await runA;
  assert.equal(resultA.status, "ok", JSON.stringify(resultA));
  const { lastSequence } = await store.getAuditHealth();
  assert.equal(resultA.lastSequence, lastSequence, "A archived through the source's last sequence");
  assert.equal(archive.puts.length, resultA.archivedBatches, "only A's batches reached the archive");
  assert.equal(existsSync(lock), false, "A released its own lock");
});

test("266 e2e (AC5/AC7): an archive cycle releases its own lock and a later cycle reacquires and continues from the acknowledged sequence", async (t) => {
  const { checkpointDir, archive, base, lock, store } = await archiveClinic(t);
  const hookA = pausingHook(lock);
  setImmediate(() => hookA.reached.then(() => hookA.resume()));
  const runA = await runArchiveCycle({ ...base, hooks: { beforeSend: hookA.beforeSend } });
  assert.equal(runA.status, "ok", JSON.stringify(runA));
  assert.equal(existsSync(lock), false, "A's rightful release frees the lane");
  assert.equal(existsSync(`${lock}.reclaim`), false);
  const firstSequence = runA.lastSequence;

  await messages(store, 2, 5);
  const { lastSequence } = await store.getAuditHealth();
  const hookC = pausingHook(lock);
  setImmediate(() => hookC.reached.then(() => hookC.resume()));
  const runC = await runArchiveCycle({ ...base, hooks: { beforeSend: hookC.beforeSend } });
  assert.equal(runC.status, "ok", JSON.stringify(runC));
  assert.equal(runC.archivedEvents, lastSequence - firstSequence, "C archives only what A had not");
  assert.equal(runC.lastSequence, lastSequence);
  assert.equal((await readCheckpoint(checkpointDir, "north")).lastSequence, lastSequence, "the checkpoint continues from A's acknowledged sequence");
  assert.equal(existsSync(lock), false, "C released its own lock");
  assert.equal(archive.puts.length, runA.archivedBatches + runC.archivedBatches);

  const [ownerA, ownerC] = [hookA.seen[0], hookC.seen[0]].map((text) => JSON.parse(text));
  assert.match(ownerA.token, UUID, "each cycle's lock record carries an owner token");
  assert.match(ownerC.token, UUID);
  assert.notEqual(ownerA.token, ownerC.token, "the later cycle holds its own acquisition, not A's");
});
