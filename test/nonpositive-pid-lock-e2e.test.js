// #267 e2e: the public archive entry point (runArchiveCycle, lib/archive/delivery.js) with a DIRECTORY checkpoint whose
// lane holds a planted same-host lock with a non-positive PID. The cycle is refused with ARCHIVE_LOCKED, sends nothing
// and leaves the lock byte-for-byte unchanged; a dead positive PID lock is still reclaimed and the cycle archives.
// Real SQLite store, the in-memory WORM writer (test/helpers/memoryArchive.js), real signer. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { runArchiveCycle } from "../lib/archive/delivery.js";
import { openCheckpoint } from "../lib/archive/checkpoint.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { createMemoryArchive, memoryAlerts } from "./helpers/memoryArchive.js";
import { prescriptionStore } from "./helpers/retention.js";

const FIVE_YEARS = 1827;
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const record = (pid) => JSON.stringify({ pid, host: os.hostname(), at: "2026-12-27T00:00:00.000Z" });

// The synthetic policy of test/checkpoint-lock-owner-e2e.test.js.
function policyFor() {
  return validatePolicy({
    policyFormat: 1, policyVersion: "synthetic-267-1", status: "test", environment: "test", synthetic: true,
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

async function archiveClinic(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  for (let i = 1; i <= 4; i += 1) {
    await temp.store.appendAgentMessage({
      conversationId: "conv-267", fromAgent: i % 2 ? "clinic" : "rx-recommendation", toAgent: i % 2 ? "rx-recommendation" : "clinic",
      kind: i % 2 ? "request" : "response", content: `Synthetic agent message ${i}`, initiator: staff,
    }, { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
  }
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-267-e2e-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  const policy = policyFor();
  const { privateKeyPem } = generateSigningKeyPair();
  const archive = createMemoryArchive(policy);
  const alerts = memoryAlerts();
  const base = { store: temp.store, policy, clinicId: "north", writer: archive.writer, signer: createSigner({ privateKeyPem, keyId: "e2e-267" }), alerts: alerts.sink, nodeEnv: "test", checkpointDir };
  return { store: temp.store, checkpointDir, archive, alerts, base, lock: path.join(checkpointDir, "north.lock") };
}

test("267 e2e (AC1/AC3/AC6): an archive cycle facing a planted negative-PID lock is refused with ARCHIVE_LOCKED and leaves the lock unchanged", async (t) => {
  const { checkpointDir, archive, alerts, base, lock } = await archiveClinic(t);
  for (const pid of [-999999, 0]) {
    const planted = record(pid);
    await writeFile(lock, planted);
    await assert.rejects(openCheckpoint(checkpointDir, { clinicId: "north" }), { code: "ARCHIVE_LOCKED" }, `openCheckpoint refuses pid ${pid}`);
    const run = await runArchiveCycle(base);
    assert.equal(run.status, "failed", JSON.stringify(run));
    assert.equal(run.code, "ARCHIVE_LOCKED", `pid ${pid}`);
    assert.equal(run.archivedBatches, 0);
    assert.equal(readFileSync(lock, "utf8"), planted, `pid ${pid} lock is byte-for-byte unchanged`);
    assert.equal(existsSync(`${lock}.reclaim`), false);
  }
  assert.equal(archive.puts.length, 0, "nothing reached the archive");
  assert.deepEqual(alerts.received.map((alert) => [alert.alert, alert.details.code]), Array(2).fill(["archive_append_failed", "ARCHIVE_LOCKED"]));
});

test("267 e2e (AC2): an archive cycle reclaims a dead positive same-host PID lock and archives through the last sequence", async (t) => {
  const { archive, base, lock, store } = await archiveClinic(t);
  const exited = spawnSync(process.execPath, ["-e", ""], { timeout: 30000 });
  assert.equal(exited.status, 0);
  await writeFile(lock, record(exited.pid));
  const run = await runArchiveCycle(base);
  assert.equal(run.status, "ok", JSON.stringify(run));
  assert.equal(run.lastSequence, (await store.getAuditHealth()).lastSequence);
  assert.equal(archive.puts.length, run.archivedBatches);
  assert.equal(existsSync(lock), false, "the cycle released its own lock");
});
