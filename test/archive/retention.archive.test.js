// #53 MA-11 END-TO-END through the operator entry point (`node scripts/archive.js`) against the real node:sqlite
// clinic authority and the pinned local Object Lock provider (npm run test:archive). Agent-to-agent messages and
// controlled-substance log rows (created with the exact K4 DDL, #51's table) are archived to their own
// five-year COMPLIANCE classes, verified, and restored into isolated storage. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { fixture, credentialEnv, provisionBuckets, syntheticPolicy, seedClinic, tempDir, openStore, staff } from "./helpers.js";
import { generateSigningKeyPair } from "../../lib/archive/signing.js";
import { AUTHORITY_FILE } from "../../lib/storage/sqliteAuthority.js";
import { createControlledSubstanceLog, insertControlledRows } from "../helpers/retention.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "scripts", "archive.js");
const FIVE_YEARS = 1827;

async function cli(args) {
  const proc = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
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

test("retention-archive: agent messages and controlled-substance rows archive, verify and restore through the CLI", async (t) => {
  fixture();
  const source = await seedClinic(t, { patients: 3 });
  const store = openStore(source.directory);
  for (let i = 1; i <= 3; i += 1) {
    await store.appendAgentMessage({ conversationId: "conv-e2e", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request",
      content: `Synthetic consult ${i}`, initiator: staff }, { actor: { type: "system", id: "clinic-agent", clinicId: "north", role: null } });
  }
  await store.close();
  const file = path.join(source.directory, AUTHORITY_FILE);
  createControlledSubstanceLog(file);
  insertControlledRows(file, 5);

  const audit = await provisionBuckets(["clinical"]);
  const retained = await provisionBuckets(["agent-messages", "controlled-substances"], { retentionDays: FIVE_YEARS });
  const work = await tempDir(t, "vet-retention-e2e-");
  const keys = generateSigningKeyPair();
  await writeFile(path.join(work, "signing.key.pem"), keys.privateKeyPem, { mode: 0o600 });
  await writeFile(path.join(work, "signing.pub.pem"), keys.publicKeyPem);
  const base = syntheticPolicy({ ...audit, ...retained }, { classification: [
    { match: "storage.*", class: "clinical" }, { match: "patient.*", class: "clinical" }, { match: "agent.*", class: "clinical" },
  ] });
  for (const cls of Object.keys(retained)) base.classes[cls].retention.days = FIVE_YEARS;
  await writeFile(path.join(work, "policy.json"), JSON.stringify(base, null, 2));
  const configPath = path.join(work, "archive.config.json");
  await writeFile(configPath, JSON.stringify({
    configFormat: 1, clinicId: "north", dataDir: source.directory, checkpointDir: path.join(work, "checkpoint"), policyFile: path.join(work, "policy.json"),
    signing: { keyId: "synthetic-retention-key", privateKeyFile: path.join(work, "signing.key.pem"), publicKeyFile: path.join(work, "signing.pub.pem") },
    identities: { writer: credentialEnv("writer"), operator: credentialEnv("verifier") },
    requestTimeoutMs: 2000, alerts: { file: path.join(work, "alerts.jsonl") },
  }, null, 2));

  const check = await cli(["policy-check", "--config", configPath]);
  assert.equal(check.code, 0, check.stderr);
  assert.deepEqual(check.json.retainedClasses, ["agent-messages", "controlled-substances"]);

  const run = await cli(["run", "--config", configPath]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.json.status, "ok");
  assert.deepEqual([run.json.retained["agent-messages"].archivedEvents, run.json.retained["controlled-substances"].archivedEvents], [3, 5]);

  const verify = await cli(["verify", "--config", configPath]);
  assert.equal(verify.code, 0, verify.stderr);
  assert.equal(verify.json.ok, true, JSON.stringify(verify.json.problems));
  assert.deepEqual([verify.json.retained["agent-messages"].rowCount, verify.json.retained["controlled-substances"].rowCount], [3, 5]);

  const health = await cli(["health", "--config", configPath]);
  assert.equal(health.json.retained["controlled-substances"].pendingRows, 0);

  const destination = path.join(work, "restored");
  const restore = await cli(["restore", "--config", configPath, "--to", destination]);
  assert.equal(restore.code, 0, restore.stderr);
  assert.deepEqual(restore.json.retained, { "agent-messages": 3, "controlled-substances": 5 });
  const db = new DatabaseSync(path.join(destination, "restored-audit.sqlite"), { readOnly: true });
  const rows = db.prepare("SELECT archive_class, record FROM archived_retained_rows WHERE archive_class = 'controlled-substances' ORDER BY sequence").all();
  db.close();
  assert.equal(JSON.parse(rows[0].record).row.entry_id, "entry-1");
});

test("retention-archive: run refuses when a retained table has rows but the policy has no five-year class for it", async (t) => {
  fixture();
  const source = await seedClinic(t, { patients: 1 });
  createControlledSubstanceLog(path.join(source.directory, AUTHORITY_FILE));
  insertControlledRows(path.join(source.directory, AUTHORITY_FILE), 1);
  const audit = await provisionBuckets(["clinical"]);
  const work = await tempDir(t, "vet-retention-refuse-");
  const keys = generateSigningKeyPair();
  await writeFile(path.join(work, "signing.key.pem"), keys.privateKeyPem, { mode: 0o600 });
  await writeFile(path.join(work, "signing.pub.pem"), keys.publicKeyPem);
  await writeFile(path.join(work, "policy.json"), JSON.stringify(syntheticPolicy(audit), null, 2));
  const configPath = path.join(work, "archive.config.json");
  await writeFile(configPath, JSON.stringify({
    configFormat: 1, clinicId: "north", dataDir: source.directory, checkpointDir: path.join(work, "checkpoint"), policyFile: path.join(work, "policy.json"),
    signing: { keyId: "synthetic-retention-key", privateKeyFile: path.join(work, "signing.key.pem"), publicKeyFile: path.join(work, "signing.pub.pem") },
    identities: { writer: credentialEnv("writer"), operator: credentialEnv("verifier") },
    requestTimeoutMs: 2000, alerts: { file: path.join(work, "alerts.jsonl") },
  }, null, 2));
  const run = await cli(["run", "--config", configPath]);
  assert.equal(run.code, 2, run.stderr);
  assert.equal(run.json.retained["controlled-substances"].code, "POLICY_RETENTION_REQUIRED");
  assert.match(run.stderr, /POLICY_RETENTION_REQUIRED/);
});
