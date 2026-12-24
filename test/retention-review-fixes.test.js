// #53 review fixes (tester Low findings): `archive health` reflects the retained lanes, and verify checks the first
// archived row's prev_hash against the genesis value and each batch's first row against the previous batch's last.
// Real SQLite authority, real CLI (health needs no archive credentials) and the in-memory WORM transport. Synthetic data.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { openRetainedSource, RETAINED_GENESIS_HASH } from "../lib/storage/retainedTables.js";
import { runRetainedArchiveCycle } from "../lib/archive/retained.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { createMemoryArchive, memoryAlerts } from "./helpers/memoryArchive.js";
import { authorityFile, createControlledSubstanceLog, insertControlledRows, prescriptionStore } from "./helpers/retention.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const CLI = path.join(repo, "scripts", "archive.js");
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

const policyInput = ({ retained = true, alertAfterMs = 3_600_000 } = {}) => ({
  policyFormat: 1, policyVersion: "synthetic-retention-fix-1", status: "test", environment: "test", synthetic: true,
  target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
  classes: {
    clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
    ...(retained ? {
      "agent-messages": { bucket: "t-agent-messages", retention: { mode: "COMPLIANCE", days: 1827 } },
      "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: 1827 } },
    } : {}),
  },
  classification: [{ match: "storage.*", class: "clinical" }, { match: "patient.*", class: "clinical" }, { match: "agent.*", class: "clinical" }],
  batching: { maxEvents: 2, maxBytes: 65536 },
  delivery: { maxAttempts: 2, baseDelayMs: 1, maxBatchesPerRun: 100, alertAfterMs },
  holds: { enabled: true, requiredApprovals: 2 },
  disposition: { enabled: true, requiredApprovals: 2 },
});

async function clinic(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  return temp;
}

async function health(t, temp, policy) {
  const work = await mkdtemp(path.join(os.tmpdir(), "vet-retention-health-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  const keys = generateSigningKeyPair();
  await writeFile(path.join(work, "signing.pub.pem"), keys.publicKeyPem);
  await writeFile(path.join(work, "policy.json"), JSON.stringify(policy));
  await writeFile(path.join(work, "archive.config.json"), JSON.stringify({
    configFormat: 1, clinicId: "north", dataDir: path.dirname(temp.patientsPath), checkpointDir: path.join(work, "checkpoint"),
    policyFile: path.join(work, "policy.json"), signing: { keyId: "synthetic", publicKeyFile: path.join(work, "signing.pub.pem") },
    identities: {}, requestTimeoutMs: 1000, alerts: {},
  }));
  const proc = spawn(process.execPath, [CLI, "health", "--config", path.join(work, "archive.config.json")], { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (c) => { stdout += c; });
  proc.stderr.setEncoding("utf8").on("data", (c) => { stderr += c; });
  const [code] = await once(proc, "close");
  return { code, stderr, json: JSON.parse(stdout.trim().split("\n").at(-1)) };
}

test("retention-fix: archive health degrades with run's exit mapping when a retained lane is refused or lagging", async (t) => {
  const temp = await clinic(t);
  // Audit lane is healthy (nothing pending is old), but the controlled-substance table has rows and no policy class.
  const empty = await health(t, temp, policyInput({ retained: false }));
  assert.equal(empty.code, 0, empty.stderr);
  assert.deepEqual([empty.json.status, empty.json.retainedStatus], ["ok", "ok"]);

  createControlledSubstanceLog(authorityFile(temp));
  insertControlledRows(authorityFile(temp), 2);
  const refused = await health(t, temp, policyInput({ retained: false }));
  assert.equal(refused.code, 2, "same exit as run for a refused retained lane");
  assert.equal(refused.json.status, "degraded");
  assert.equal(refused.json.retainedStatus, "refused");
  assert.deepEqual([refused.json.retained["controlled-substances"].status, refused.json.retained["controlled-substances"].code], ["refused", "POLICY_RETENTION_REQUIRED"]);
  assert.match(refused.stderr, /POLICY_RETENTION_REQUIRED/);

  // With five-year classes but nothing archived and a tiny alert window, the pending rows are lagging (exit 4).
  await temp.store.appendAgentMessage({ conversationId: "c-1", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request",
    content: "Synthetic consult", initiator: staff }, { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const lagging = await health(t, temp, policyInput({ alertAfterMs: 1 }));
  assert.equal(lagging.json.retained["agent-messages"].status, "lagging");
  assert.equal(lagging.json.retained["agent-messages"].pendingRows, 1);
  assert.ok(["degraded", "lagging"].includes(lagging.json.status));
  assert.equal(lagging.code, 4);
});

function insertRows(file, rows) {
  const db = new DatabaseSync(file);
  try {
    const insert = db.prepare(`INSERT INTO controlled_substance_log (entry_id, visit_id, patient_id, drug_name, fda_reference, schedule, quantity, units,
      prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const { i, prev, hash } of rows) {
      insert.run(`entry-${i}`, `visit-${i}`, `patient-${i}`, "Synthetic Schedule Drug", null, "II", 1, "tablets", "Dr. Synthetic Vet", "AS0000000",
        "2026-12-20T10:00:00.000Z", "staff-1", `event-${i}`, prev, hash);
    }
  } finally { db.close(); }
}

async function archiveAndVerify(t, rows) {
  const temp = await clinic(t);
  createControlledSubstanceLog(authorityFile(temp));
  insertRows(authorityFile(temp), rows);
  const policy = validatePolicy(policyInput());
  const kit = createMemoryArchive(policy);
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-retention-genesis-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  const source = openRetainedSource({ file: authorityFile(temp) });
  t.after(() => source.close());
  const run = await runRetainedArchiveCycle({ store: temp.store, source, policy, clinicId: "north", writer: kit.writer, checkpointDir,
    signer: createSigner({ privateKeyPem, keyId: "fix" }), alerts: memoryAlerts().sink, nodeEnv: "test" });
  assert.equal(run.classes["controlled-substances"].status, "ok");
  return verifyArchive({ operator: kit.operator, policy, publicKeyPem, clinicId: "north" });
}

const h = (n) => crypto.createHash("sha256").update(`row-${n}`).digest("hex");
const chainProblems = (report) => report.problems.filter((p) => p.code === "source_chain_mismatch").map((p) => p.sequence);

test("retention-fix: verify checks the first archived row against the genesis prev_hash", async (t) => {
  const valid = await archiveAndVerify(t, [{ i: 1, prev: RETAINED_GENESIS_HASH, hash: h(1) }, { i: 2, prev: h(1), hash: h(2) }]);
  assert.equal(valid.ok, true, JSON.stringify(valid.problems));
  const wrongStart = await archiveAndVerify(t, [{ i: 1, prev: "f".repeat(64), hash: h(1) }, { i: 2, prev: h(1), hash: h(2) }]);
  assert.equal(wrongStart.ok, false);
  assert.deepEqual(chainProblems(wrongStart), [1]);
});

test("retention-fix: verify checks a batch's first row against the previous batch's last row", async (t) => {
  // maxEvents 2: batches are [1,2] and [3,4]; row 3 (first of batch 2) does not link to row 2.
  const report = await archiveAndVerify(t, [
    { i: 1, prev: RETAINED_GENESIS_HASH, hash: h(1) }, { i: 2, prev: h(1), hash: h(2) },
    { i: 3, prev: h(99), hash: h(3) }, { i: 4, prev: h(3), hash: h(4) },
  ]);
  assert.equal(report.retained["controlled-substances"].batches.length, 2);
  assert.deepEqual(chainProblems(report), [3]);
});
