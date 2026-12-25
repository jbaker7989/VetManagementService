// #142 DB-09 END-TO-END against the pinned local Object Lock provider (npm run test:archive) AND PostgreSQL 16
// (VET_PG_TEST_URL): the operator CLI (`node scripts/archive.js run` then `verify`) exports the five-year retained
// tables, read through the archive-reader identity, into their own COMPLIANCE classes and verifies them. Records are
// unchanged and no credential is printed. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { fixture, credentialEnv, provisionBuckets, syntheticPolicy } from "./helpers.js";
import { generateSigningKeyPair } from "../../lib/archive/signing.js";
import { readerFixture, PG_SKIP, SCHEMA } from "../helpers/archiveReaderPg.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FIVE_YEARS = 1827;

async function cli(args, env) {
  const base = { ...process.env };
  for (const key of ["VET_STORAGE", "DATABASE_URL", "VET_PG_SSL", "VET_CLINIC_ID", "VET_ARCHIVE_READER_DATABASE_URL"]) delete base[key];
  const proc = spawn(process.execPath, [path.join(ROOT, "scripts", "archive.js"), ...args], { cwd: ROOT, env: { ...base, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (c) => { stdout += c; });
  proc.stderr.setEncoding("utf8").on("data", (c) => { stderr += c; });
  const [code] = await once(proc, "close");
  let json = null;
  try { json = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1)); } catch { json = null; }
  return { code, stdout, stderr, json };
}

test("db09-archive: run and verify export the retained tables read through the archive-reader identity", { skip: PG_SKIP, timeout: 300000 }, async (t) => {
  fixture();
  const f = await readerFixture(t);
  const store = await f.seed({ messages: 3, controlled: 4 });
  const messageIds = (await store.listAgentMessages()).map((m) => m.messageId);
  await store.close();
  const before = await f.retainedDigest();

  const audit = await provisionBuckets(["clinical"]);
  const retained = await provisionBuckets(["agent-messages", "controlled-substances"], { retentionDays: FIVE_YEARS });
  const keys = generateSigningKeyPair();
  await writeFile(path.join(f.directory, "signing.key.pem"), keys.privateKeyPem, { mode: 0o600 });
  await writeFile(path.join(f.directory, "signing.pub.pem"), keys.publicKeyPem);
  const policy = syntheticPolicy({ ...audit, ...retained }, { classification: ["storage", "patient", "agent", "clinic", "system", "visit"].map((p) => ({ match: `${p}.*`, class: "clinical" })) });
  for (const cls of Object.keys(retained)) policy.classes[cls].retention.days = FIVE_YEARS;
  await writeFile(path.join(f.directory, "policy.json"), JSON.stringify(policy, null, 2));
  const config = path.join(f.directory, "archive.config.json");
  await writeFile(config, JSON.stringify({
    configFormat: 1, clinicId: f.clinicId, dataDir: f.directory, policyFile: "policy.json",
    signing: { keyId: "synthetic-142", privateKeyFile: "signing.key.pem", publicKeyFile: "signing.pub.pem" },
    identities: { writer: credentialEnv("writer"), operator: credentialEnv("verifier") },
    requestTimeoutMs: 5000, alerts: {},
  }));
  const env = { VET_STORAGE: "postgres", DATABASE_URL: f.urlFor("app"), VET_ARCHIVE_READER_DATABASE_URL: f.urlFor("reader") };

  const run = await cli(["run", "--config", config], env);
  assert.equal(run.code, 0, run.stderr);
  assert.deepEqual([run.json.retained["agent-messages"].archivedEvents, run.json.retained["controlled-substances"].archivedEvents], [3, 4]);
  const verify = await cli(["verify", "--config", config], env);
  assert.equal(verify.code, 0, verify.stderr);
  assert.equal(verify.json.ok, true, JSON.stringify(verify.json.problems));
  assert.deepEqual(Object.fromEntries(Object.entries(verify.json.retained).map(([cls, lane]) => [cls, [lane.rowCount, lane.firstSequence, lane.lastSequence, lane.gaps.length]])),
    { "agent-messages": [3, 1, 3, 0], "controlled-substances": [4, 1, 4, 0] });
  assert.equal(messageIds.length, 3);
  const health = await cli(["health", "--config", config], env);
  assert.equal(health.code, 0, health.stderr);
  assert.deepEqual([health.json.retained["agent-messages"].pendingRows, health.json.retained["controlled-substances"].pendingRows], [0, 0]);

  // A second run with a revoked reader grant is refused before anything is sent.
  await f.migrator.query(`REVOKE SELECT ON ${SCHEMA}.controlled_substance_log FROM ${f.roles.reader}`);
  const refused = await cli(["run", "--config", config], env);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /ARCHIVE_READER_GRANT_MISSING/);
  for (const output of [run, verify, health, refused]) {
    for (const secret of Object.values(f.passwords)) assert.ok(!(output.stdout + output.stderr).includes(secret));
  }
  assert.deepEqual(await f.retainedDigest(), before);
});
