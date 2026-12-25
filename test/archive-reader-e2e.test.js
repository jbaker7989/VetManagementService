// #142 DB-09 END-TO-END through the operator entry points (`node scripts/archive.js`, `node scripts/db-migrate.js`)
// with VET_STORAGE=postgres on a throwaway PostgreSQL 16 database and real LOGIN roles. The retained-table reader
// connects as the archive-reader identity (VET_ARCHIVE_READER_DATABASE_URL): health reports the seeded retained rows
// through it, a missing or revoked reader fails closed, and mutations attempted with the reader identity are denied
// with a nonzero exit, code-only output and unchanged records. No password or URL is ever printed. Synthetic data only.
// The real-provider export/verify of the same path is test/archive/archive-reader-pg.archive.test.js.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { readerFixture, PG_SKIP, SCHEMA } from "./helpers/archiveReaderPg.js";
import { generateSigningKeyPair } from "../lib/archive/signing.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function node(script, args, env) {
  const base = { ...process.env };
  for (const key of ["VET_STORAGE", "DATABASE_URL", "VET_PG_SSL", "VET_CLINIC_ID", "VET_ARCHIVE_READER_DATABASE_URL"]) delete base[key];
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", script), ...args], { cwd: ROOT, env: { ...base, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (c) => { stdout += c; });
  child.stderr.setEncoding("utf8").on("data", (c) => { stderr += c; });
  const [code] = await once(child, "close");
  let json = null;
  try { json = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1)); } catch { json = null; }
  return { code, stdout, stderr, json };
}

async function archiveConfig(f) {
  const keys = generateSigningKeyPair();
  await writeFile(path.join(f.directory, "signing.key.pem"), keys.privateKeyPem, { mode: 0o600 });
  await writeFile(path.join(f.directory, "signing.pub.pem"), keys.publicKeyPem);
  await writeFile(path.join(f.directory, "policy.json"), JSON.stringify({
    policyFormat: 1, policyVersion: "synthetic-142-e2e", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      "agent-messages": { bucket: "t-agent", retention: { mode: "COMPLIANCE", days: 1827 } },
      "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: 1827 } },
    },
    classification: ["storage", "patient", "agent", "clinic", "system", "visit"].map((prefix) => ({ match: `${prefix}.*`, class: "clinical" })),
    batching: { maxEvents: 100, maxBytes: 1048576 },
    delivery: { maxAttempts: 1, baseDelayMs: 1, maxBatchesPerRun: 10, alertAfterMs: 86400000 },
    holds: { enabled: false, requiredApprovals: 2 }, disposition: { enabled: false, requiredApprovals: 2 },
  }));
  const file = path.join(f.directory, "archive.config.json");
  await writeFile(file, JSON.stringify({
    configFormat: 1, clinicId: f.clinicId, dataDir: f.directory, policyFile: "policy.json",
    signing: { keyId: "synthetic-142", privateKeyFile: "signing.key.pem", publicKeyFile: "signing.pub.pem" },
    identities: { writer: { accessKeyIdEnv: "DB09_WRITER_KEY", secretAccessKeyEnv: "DB09_WRITER_SECRET" } },
    requestTimeoutMs: 500, alerts: {},
  }));
  return file;
}

const leaks = (f, output) => [...Object.values(f.passwords), "postgres://", "postgresql://", f.database, "Synthetic consult", "AN1234563"]
  .filter((value) => output.includes(value));

test("db09-e2e: archive health reads the retained tables through the archive-reader identity and fails closed without it", { skip: PG_SKIP, timeout: 120000 }, async (t) => {
  const f = await readerFixture(t);
  const store = await f.seed({ messages: 3, controlled: 2 });
  await store.close();
  const config = await archiveConfig(f);
  const env = { VET_STORAGE: "postgres", DATABASE_URL: f.urlFor("app"), VET_ARCHIVE_READER_DATABASE_URL: f.urlFor("reader") };
  const before = await f.retainedDigest();

  const health = await node("archive.js", ["health", "--config", config], env);
  assert.equal(health.code, 0, health.stderr);
  assert.deepEqual(Object.fromEntries(Object.entries(health.json.retained).map(([cls, c]) => [cls, [c.table, c.present, c.sourceLastSequence, c.pendingRows]])), {
    "agent-messages": ["agent_messages", true, 3, 3], "controlled-substances": ["controlled_substance_log", true, 2, 2],
  });
  assert.deepEqual(leaks(f, health.stdout + health.stderr), []);

  // On PostgreSQL the reader identity is mandatory: the app role is never used to read the retained tables.
  const missing = await node("archive.js", ["health", "--config", config], { ...env, VET_ARCHIVE_READER_DATABASE_URL: "" });
  assert.equal(missing.code, 2);
  assert.equal(missing.stderr.trim(), "archive: ARCHIVE_READER_NOT_CONFIGURED");
  const appAsReader = await node("archive.js", ["health", "--config", config], { ...env, VET_ARCHIVE_READER_DATABASE_URL: f.urlFor("app") });
  assert.equal(appAsReader.code, 2);
  assert.equal(appAsReader.stderr.trim(), "archive: ARCHIVE_READER_PRIVILEGED");

  // A revoked grant fails closed with a code, and a db:migrate replay restores it.
  await f.migrator.query(`REVOKE SELECT ON ${SCHEMA}.agent_messages FROM ${f.roles.reader}`);
  const revoked = await node("archive.js", ["health", "--config", config], env);
  assert.equal(revoked.code, 2);
  assert.equal(revoked.stderr.trim(), "archive: ARCHIVE_READER_GRANT_MISSING");
  await f.runMigrate();
  assert.equal((await node("archive.js", ["health", "--config", config], env)).code, 0);

  // Wrong password (rotated or revoked login): unavailable, and the URL is never echoed.
  const wrong = new URL(f.urlFor("reader")); wrong.password = "not-the-password";
  const badLogin = await node("archive.js", ["health", "--config", config], { ...env, VET_ARCHIVE_READER_DATABASE_URL: wrong.toString() });
  assert.notEqual(badLogin.code, 0);
  assert.match(badLogin.stderr.trim(), /^archive: [A-Z_]+$/);
  assert.ok(!badLogin.stderr.includes("not-the-password"));
  for (const run of [missing, appAsReader, revoked, badLogin]) assert.deepEqual(leaks(f, run.stdout + run.stderr), []);
  assert.deepEqual(await f.retainedDigest(), before);
});

test("db09-e2e: mutations attempted with the archive-reader identity are denied, safely, and change nothing", { skip: PG_SKIP, timeout: 120000 }, async (t) => {
  const f = await readerFixture(t);
  const store = await f.seed({ messages: 2, controlled: 2 });
  await store.close();
  const config = await archiveConfig(f);
  const readerUrl = f.urlFor("reader");
  const before = await f.retainedDigest();
  const checkpoints = async () => (await f.admin.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.archive_checkpoints`)).rows[0].n;
  const grants = async () => (await f.admin.query("SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE grantee = $1", [f.roles.reader])).rows[0].n;
  const writerEnv = { DB09_WRITER_KEY: "SYNTHETICKEY", DB09_WRITER_SECRET: "synthetic-secret" };

  // A reader identity that has been given a write grant (drift toward the app role) is refused by `run` before it
  // reads a retained row, and the grant cannot be used through the archiver.
  await f.migrator.query(`GRANT INSERT, UPDATE ON ${SCHEMA}.agent_messages TO ${f.roles.reader}`);
  const drifted = await node("archive.js", ["run", "--config", config], { VET_STORAGE: "postgres", DATABASE_URL: f.urlFor("app"), VET_ARCHIVE_READER_DATABASE_URL: readerUrl, ...writerEnv });
  assert.equal(drifted.code, 2, drifted.stderr);
  assert.match(drifted.stderr, /^archive: ARCHIVE_READER_PRIVILEGED$/m);
  assert.deepEqual(leaks(f, drifted.stdout + drifted.stderr), []);
  await f.runMigrate(); // replay removes the drift
  const [checkpointsBefore, grantsBefore] = [await checkpoints(), await grants()];

  // The archiver run with the reader as its store identity cannot write its checkpoint, lock state or alerts.
  const run = await node("archive.js", ["run", "--config", config], {
    VET_STORAGE: "postgres", DATABASE_URL: readerUrl, VET_ARCHIVE_READER_DATABASE_URL: readerUrl, ...writerEnv,
  });
  assert.notEqual(run.code, 0, run.stdout);
  assert.match(run.stderr.trim(), /^archive: [A-Z_]+( [a-z_ ]+)?$/);
  // The migration job with the reader identity cannot create, grant or alter anything.
  const migrate = await node("db-migrate.js", [], { VET_STORAGE: "postgres", DATABASE_URL: readerUrl });
  assert.equal(migrate.code, 1);
  assert.match(migrate.stderr.trim(), /^.*db:migrate: migration failed \([A-Za-z0-9_]+\)$/);
  for (const output of [run, migrate]) assert.deepEqual(leaks(f, output.stdout + output.stderr), []);

  assert.deepEqual(await f.retainedDigest(), before, "retained and audit rows unchanged");
  assert.equal(await checkpoints(), checkpointsBefore);
  assert.equal(await grants(), grantsBefore, "the reader could not widen its own grants");
});
