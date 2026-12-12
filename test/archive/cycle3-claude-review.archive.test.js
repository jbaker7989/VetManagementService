// Cycle 3 independent Claude review: adversarial #18 checks against the REAL pinned local Object Lock provider
// (npm run test:archive), the real SQLite clinic authority and the real operator CLI. Synthetic data only; the
// provider is a development fixture on this host and proves adapter semantics, NOT production immutability.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { ListObjectVersionsCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { fixture, credentials, credentialEnv, rawClient, provisionBuckets, syntheticPolicy, seedClinic, tempDir, openStore } from "./helpers.js";
import { validatePolicy } from "../../lib/archive/policy.js";
import { createWriterTransport, createOperatorTransport } from "../../lib/archive/s3Transport.js";
import { createSigner, generateSigningKeyPair } from "../../lib/archive/signing.js";
import { createAlertSink } from "../../lib/archive/alerts.js";
import { runArchiveCycle } from "../../lib/archive/delivery.js";
import { verifyArchive } from "../../lib/archive/verify.js";
import { reconcileArchive } from "../../lib/archive/reconcile.js";
import { batchKey } from "../../lib/archive/batch.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = path.join(ROOT, "scripts", "archive.js");
const keys = generateSigningKeyPair();
const signer = createSigner({ privateKeyPem: keys.privateKeyPem, keyId: "synthetic-review-key" });

async function cli(args) {
  const proc = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  proc.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const [code] = await once(proc, "close");
  return { code, stdout, stderr };
}

async function archiveClinic(t, { policy, clinicId, patients = 3 }) {
  const source = await seedClinic(t, { clinicId, patients, security: 0 });
  const checkpointDir = await tempDir(t, `vet-c3r-ckpt-${clinicId}-`);
  const writer = createWriterTransport({ policy, credentials: credentials("writer"), requestTimeoutMs: 2000 });
  const store = openStore(source.directory);
  try {
    const result = await runArchiveCycle({ store, policy, clinicId, writer, checkpointDir, signer, alerts: createAlertSink({}), nodeEnv: "test" });
    assert.equal(result.status, "ok", `${clinicId} archived`);
  } finally {
    writer.close();
    await store.close();
  }
  return { source, checkpointDir };
}

const versionsUnder = async (bucket, prefix) => {
  const client = rawClient("verifier");
  try { return (await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix }))).Versions ?? []; } finally { client.destroy(); }
};

test("C3R archive-cli: a hold case cannot place or release a legal hold on another clinic's archived evidence in a shared bucket", async (t) => {
  fixture();
  const buckets = await provisionBuckets(["clinical"]);
  const policyInput = syntheticPolicy(buckets);
  const policy = validatePolicy(policyInput);
  const north = await archiveClinic(t, { policy, clinicId: "north" });
  await archiveClinic(t, { policy, clinicId: "south" });
  const [southVersion] = await versionsUnder(buckets.clinical, `${policy.target.prefix}/clinics/south/`);
  const [northVersion] = await versionsUnder(buckets.clinical, `${policy.target.prefix}/clinics/north/`);
  assert.ok(southVersion && northVersion);

  const work = await tempDir(t, "vet-c3r-hold-");
  await writeFile(path.join(work, "policy.json"), JSON.stringify(policyInput));
  await writeFile(path.join(work, "signing.pub.pem"), keys.publicKeyPem);
  await writeFile(path.join(work, "archive.config.json"), JSON.stringify({
    configFormat: 1, clinicId: "north", dataDir: north.source.directory, checkpointDir: north.checkpointDir, policyFile: path.join(work, "policy.json"),
    signing: { keyId: "synthetic-review-key", publicKeyFile: path.join(work, "signing.pub.pem") },
    identities: { operator: credentialEnv("verifier"), hold: credentialEnv("hold") }, requestTimeoutMs: 2000, alerts: { file: path.join(work, "alerts.jsonl") },
  }));
  const approvals = [{ by: "synthetic-owner", role: "compliance_owner" }, { by: "synthetic-security", role: "security_operator" }];
  const caseFile = async (name, version) => {
    const file = path.join(work, name);
    await writeFile(file, JSON.stringify({ caseId: "SYN-C3R-HOLD", synthetic: true, reason: "investigation", approvals,
      objects: [{ archiveClass: "clinical", key: version.Key, versionId: version.VersionId }] }));
    return file;
  };
  const operator = createOperatorTransport({ policy, credentials: credentials("verifier") });
  t.after(() => operator.close());
  const holdOf = async (version) => (await operator.describeVersion({ archiveClass: "clinical", key: version.Key, versionId: version.VersionId })).legalHold;

  const foreign = await cli(["hold", "apply", "--config", path.join(work, "archive.config.json"), "--case", await caseFile("south-case.json", southVersion)]);
  assert.equal(foreign.code, 2, `refused: ${foreign.stdout}${foreign.stderr}`);
  assert.match(foreign.stderr, /HOLD_CASE_INVALID/);
  assert.equal(await holdOf(southVersion), "OFF", "south's evidence was not touched by north's operator");

  // Positive control through the same entry point: north's own version is held and released.
  const own = await caseFile("north-case.json", northVersion);
  const applied = await cli(["hold", "apply", "--config", path.join(work, "archive.config.json"), "--case", own]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(await holdOf(northVersion), "ON");
  assert.equal((await cli(["hold", "release", "--config", path.join(work, "archive.config.json"), "--case", own])).code, 0);
  assert.equal(await holdOf(northVersion), "OFF");
});

test("C3R archive-provider: an oversized object planted at the next batch key is reported from inventory size without being read, and reconcile quarantines", async (t) => {
  fixture();
  const buckets = await provisionBuckets(["clinical"]);
  const policy = validatePolicy(syntheticPolicy(buckets));
  const north = await archiveClinic(t, { policy, clinicId: "north", patients: 2 });
  const operator = createOperatorTransport({ policy, credentials: credentials("verifier"), requestTimeoutMs: 5000 });
  t.after(() => operator.close());
  const before = await verifyArchive({ operator, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north" });
  assert.equal(before.ok, true);

  // An actor with put access (the fixture root stands in for a compromised writer) plants 33 MiB at the next key.
  const planted = batchKey({ prefix: policy.target.prefix, clinicId: "north", archiveClass: "clinical", batchIndex: before.batches.length,
    firstSequence: before.lastSequence + 1, lastSequence: before.lastSequence + 1 });
  const root = rawClient("root");
  await root.send(new PutObjectCommand({ Bucket: buckets.clinical, Key: planted, Body: Buffer.alloc(33 * 1024 * 1024, 0x20) }));
  root.destroy();

  const after = await verifyArchive({ operator, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north" });
  assert.equal(after.ok, false);
  assert.ok(after.problems.some((p) => p.code === "object_too_large" && p.key === planted), JSON.stringify(after.problems));
  assert.equal(after.lastSequence, before.lastSequence, "verified evidence is unchanged");

  const alerts = [];
  const store = openStore(north.source.directory);
  const result = await reconcileArchive({ operator, store, closeStore: true, policy, publicKeyPem: keys.publicKeyPem, clinicId: "north",
    checkpointDir: north.checkpointDir, alerts: { emit: async (alert) => { alerts.push(alert); } }, nodeEnv: "test" });
  assert.equal(result.status, "quarantined");
  assert.ok(alerts.some((a) => a.alert === "archive_integrity_conflict"));
});
