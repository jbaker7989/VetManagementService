// #53 MA-11 tester re-test of the review fixes (9bc74fc). Synthetic data only.
// Probes: a tampered first archived row, a lost batch in the middle of a retained class, and archive health with
// mixed retained lane states (function level and through the real CLI).
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { openRetainedSource, RETAINED_GENESIS_HASH } from "../lib/storage/retainedTables.js";
import { runRetainedArchiveCycle, retainedHealth, retainedCheckpointDir } from "../lib/archive/retained.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { checkpointPath, initialState } from "../lib/archive/checkpoint.js";
import { createMemoryArchive, memoryAlerts } from "./helpers/memoryArchive.js";
import { authorityFile, createControlledSubstanceLog, prescriptionStore } from "./helpers/retention.js";

const repo = path.resolve(new URL("..", import.meta.url).pathname);
const CLI = path.join(repo, "scripts", "archive.js");
const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

const policyInput = ({ retained = true, alertAfterMs = 3_600_000 } = {}) => ({
  policyFormat: 1, policyVersion: "synthetic-retest-1", status: "test", environment: "test", synthetic: true,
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

const h = (n) => crypto.createHash("sha256").update(`retest-row-${n}`).digest("hex");

async function clinic(t) {
  const temp = await prescriptionStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  createControlledSubstanceLog(authorityFile(temp));
  return temp;
}

// Rows 1..n correctly chained from the genesis value.
function insertChain(file, n) {
  const db = new DatabaseSync(file);
  try {
    const insert = db.prepare(`INSERT INTO controlled_substance_log (entry_id, visit_id, patient_id, drug_name, fda_reference, schedule, quantity, units,
      prescribed_by, dea_registration, prescribed_at, approved_by, event_id, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (let i = 1; i <= n; i += 1) {
      insert.run(`entry-${i}`, `visit-${i}`, `patient-${i}`, "Synthetic Schedule Drug", null, "II", 1, "tablets", "Dr. Synthetic Vet", "AS0000000",
        "2026-12-20T10:00:00.000Z", "staff-1", `event-${i}`, i === 1 ? RETAINED_GENESIS_HASH : h(i - 1), h(i));
    }
  } finally { db.close(); }
}

async function archived(t, rows) {
  const temp = await clinic(t);
  insertChain(authorityFile(temp), rows);
  const policy = validatePolicy(policyInput());
  const kit = createMemoryArchive(policy);
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-retest-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  const source = openRetainedSource({ file: authorityFile(temp) });
  t.after(() => source.close());
  const run = await runRetainedArchiveCycle({ store: temp.store, source, policy, clinicId: "north", writer: kit.writer, checkpointDir,
    signer: createSigner({ privateKeyPem, keyId: "retest" }), alerts: memoryAlerts().sink, nodeEnv: "test" });
  assert.equal(run.classes["controlled-substances"].status, "ok", JSON.stringify(run));
  const verify = () => verifyArchive({ operator: kit.operator, policy, publicKeyPem, clinicId: "north" });
  const baseline = await verify();
  assert.equal(baseline.ok, true, JSON.stringify(baseline.problems));
  return { kit, verify };
}

const classProblems = (report, cls = "controlled-substances") => report.problems.filter((p) => p.archiveClass === cls).map((p) => p.code);

test("retention-retest: tampering with the first archived row's prev_hash is detected", async (t) => {
  const { kit, verify } = await archived(t, 4);
  const key = kit.tamper("controlled-substances", (body) => body.replace(RETAINED_GENESIS_HASH, "a".repeat(64)));
  assert.match(key, /000000000000-000000000000001-000000000000002\.json$/, "the first batch was tampered");
  const report = await verify();
  assert.equal(report.ok, false);
  const codes = classProblems(report);
  assert.ok(codes.includes("event_hash_mismatch"), JSON.stringify(report.problems));
  assert.ok(codes.includes("source_chain_mismatch"), "the first row no longer links to the genesis value");
});

test("retention-retest: a batch lost from the middle of a retained class breaks the batch and row chains", async (t) => {
  const { kit, verify } = await archived(t, 6); // batches [1,2] [3,4] [5,6]
  const middle = [...kit.objects.keys()].find((k) => k.startsWith("controlled-substances\n") && k.includes("-000000000000003-"));
  assert.ok(middle);
  kit.objects.delete(middle); // what a broken or misconfigured provider might do
  const report = await verify();
  assert.equal(report.ok, false);
  // The batch after the hole fails the batch chain, so it is reported and not accepted; coverage stops at row 2.
  const codes = classProblems(report);
  assert.ok(codes.includes("batch_gap") && codes.includes("previous_batch_mismatch"), JSON.stringify(report.problems));
  assert.ok(report.problems.some((p) => p.code === "source_chain_mismatch" && p.sequence === 5), "row 5 does not link to row 2");
  assert.equal(report.retained["controlled-substances"].lastSequence, 2, "only verified rows count as covered");
});

async function writeState(checkpointDir, archiveClass, mutate) {
  const dir = retainedCheckpointDir(checkpointDir, archiveClass);
  await mkdir(dir, { recursive: true });
  await writeFile(checkpointPath(dir, "north"), JSON.stringify(mutate(initialState("north"))));
}

async function healthFixture(t) {
  const temp = await clinic(t);
  insertChain(authorityFile(temp), 2);
  await temp.store.appendAgentMessage({ conversationId: "c-1", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request",
    content: "Synthetic consult", initiator: staff }, { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
  const checkpointDir = await mkdtemp(path.join(os.tmpdir(), "vet-retest-health-"));
  t.after(() => rm(checkpointDir, { recursive: true, force: true }));
  return { temp, checkpointDir };
}

test("retention-retest: retainedHealth reports the worst of mixed lane states", async (t) => {
  const { temp, checkpointDir } = await healthFixture(t);
  const source = openRetainedSource({ file: authorityFile(temp) });
  t.after(() => source.close());
  const policy = validatePolicy(policyInput());

  await writeState(checkpointDir, "agent-messages", (s) => ({ ...s, failures: { consecutive: 1, lastCode: "ARCHIVE_CONFLICT", lastAt: Date.now() } }));
  await writeState(checkpointDir, "controlled-substances", (s) => ({ ...s, failures: { consecutive: 2, lastCode: "ARCHIVE_UNAVAILABLE", lastAt: Date.now() } }));
  const mixed = await retainedHealth({ source, policy, checkpointDir, clinicId: "north", alertAfterMs: 3_600_000 });
  assert.deepEqual([mixed.classes["agent-messages"].status, mixed.classes["controlled-substances"].status], ["quarantined", "lagging"]);
  assert.equal(mixed.status, "quarantined");

  // A refusal (no five-year class for a table with rows) outranks reconcile_required on another lane.
  await writeState(checkpointDir, "agent-messages", (s) => ({ ...s, pending: { state: "reconcile_required", firstSequence: 1, lastSequence: 1 } }));
  const { "controlled-substances": _cs, ...noControlled } = policyInput().classes;
  const partial = validatePolicy(policyInput({ retained: true, alertAfterMs: 3_600_000 }));
  const withoutControlled = validatePolicy({ ...policyInput(), classes: noControlled });
  assert.ok(partial);
  const worse = await retainedHealth({ source, policy: withoutControlled, checkpointDir, clinicId: "north", alertAfterMs: 3_600_000 });
  assert.deepEqual([worse.classes["agent-messages"].status, worse.classes["controlled-substances"].status], ["reconcile_required", "refused"]);
  assert.deepEqual([worse.status, worse.code], ["refused", "POLICY_RETENTION_REQUIRED"]);
});

async function cliHealth(t, temp, checkpointDir, policy) {
  const work = await mkdtemp(path.join(os.tmpdir(), "vet-retest-cli-"));
  t.after(() => rm(work, { recursive: true, force: true }));
  await writeFile(path.join(work, "signing.pub.pem"), generateSigningKeyPair().publicKeyPem);
  await writeFile(path.join(work, "policy.json"), JSON.stringify(policy));
  await writeFile(path.join(work, "archive.config.json"), JSON.stringify({
    configFormat: 1, clinicId: "north", dataDir: path.dirname(temp.patientsPath), checkpointDir,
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

// #140: the archive CLI keeps its checkpoints in the clinic database (archive_checkpoints, scope retained/<class>).
async function writeDatabaseState(temp, archiveClass, mutate) {
  await temp.store.backups.authority.write(async (tx) => {
    await tx.putArchiveCheckpoint({ scope: `retained/${archiveClass}`, clinicId: "north", state: mutate(initialState("north")), updatedAt: new Date().toISOString() });
  });
}

test("retention-retest: CLI health exits 3 when one retained lane is quarantined and another is lagging", async (t) => {
  const { temp, checkpointDir } = await healthFixture(t);
  await writeDatabaseState(temp, "agent-messages", (s) => ({ ...s, failures: { consecutive: 1, lastCode: "ARCHIVE_CONFLICT", lastAt: Date.now() } }));
  await writeDatabaseState(temp, "controlled-substances", (s) => ({ ...s, failures: { consecutive: 2, lastCode: "ARCHIVE_UNAVAILABLE", lastAt: Date.now() } }));
  const result = await cliHealth(t, temp, checkpointDir, policyInput());
  assert.equal(result.json.retainedStatus, "quarantined", JSON.stringify(result.json));
  assert.equal(result.json.status, "degraded");
  assert.equal(result.code, 3, result.stderr);
  assert.match(result.stderr, /ARCHIVE_CONFLICT/);
});
