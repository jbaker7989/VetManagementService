// #140 DB-07 end-to-end: the real recovery CLI (`npm run restore`, scripts/restore.js) lists and restores snapshots
// kept in the database, on SQLite (legacy snapshot files imported on first use) and on PostgreSQL (VET_STORAGE).
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createStore } from "../lib/store.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";
import { createPostgresAuthority, migratePostgres } from "../lib/storage/postgresAuthority.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const patient = (name) => ({ name, species: "dog" });
const seeded = (name) => ({ id: `p-${name}`, name, species: "dog" });

async function cli(args, env = {}) {
  const base = { ...process.env };
  for (const key of ["VET_STORAGE", "DATABASE_URL", "VET_PG_SSL", "VET_CLINIC_ID"]) delete base[key];
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "restore.js"), ...args], { cwd: ROOT, env: { ...base, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (c) => { stdout += c; });
  child.stderr.setEncoding("utf8").on("data", (c) => { stderr += c; });
  const [code] = await once(child, "close");
  return { code, stdout, stderr };
}

test("#140 e2e (SQLite): restore CLI imports legacy snapshot files, lists them from the database and restores one", { timeout: 60000 }, async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "db07-e2e-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  await writeFile(path.join(dataDir, "patients.json"), JSON.stringify([seeded("current")]));
  await writeFile(path.join(dataDir, "visits.json"), "[]");
  await mkdir(path.join(dataDir, "backups"));
  const id = "2026-11-30T08-00-00.000Z-abc123";
  await writeFile(path.join(dataDir, "backups", `snapshot-${id}.json`),
    JSON.stringify({ id, createdAt: "2026-11-30T08:00:00.000Z", trigger: "scheduled", patients: [seeded("legacy")], visits: [] }));
  await importLegacyFixture(dataDir); // #209: the current records come from the explicit one-time import

  const listed = await cli(["list-snapshots", "--data-dir", dataDir]);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`^${id}  2026-11-30T08:00:00.000Z  scheduled  1 patients, 0 visits$`, "m"));
  assert.ok((await readdir(path.join(dataDir, "backups"))).includes(`snapshot-${id}.json.imported`));

  const restored = await cli(["restore", id, "--data-dir", dataDir]);
  assert.equal(restored.code, 0, restored.stderr);
  const safety = restored.stdout.match(/previous state saved as snapshot (\S+)/)?.[1];
  assert.ok(safety, restored.stdout);
  const after = await cli(["list-snapshots", "--data-dir", dataDir]);
  assert.match(after.stdout, new RegExp(`^${safety.replace(/\./g, "\\.")}  \\S+  before-restore  1 patients, 0 visits$`, "m"));
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
  try { assert.deepEqual((await store.listPatients()).map((p) => p.name), ["legacy"]); } finally { await store.close(); }
  assert.deepEqual((await readdir(path.join(dataDir, "backups"))).filter((n) => /^snapshot-.*\.json$/.test(n)), [], "no snapshot files written");
});

test("#140 e2e (PostgreSQL): restore CLI lists and restores snapshots kept in PostgreSQL", { timeout: 60000, skip: process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16" }, async (t) => {
  const database = `vet_db07_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: process.env.VET_PG_TEST_URL, max: 1 });
  await admin.query(`CREATE DATABASE ${database}`);
  const url = new URL(process.env.VET_PG_TEST_URL);
  url.pathname = `/${database}`;
  const migratePool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "db07-e2e-pg-"));
  t.after(async () => {
    await migratePool.end().catch(() => {});
    // pool.end() resolves before every backend has gone; a forced drop would kill a closing client mid-shutdown.
    for (let i = 0; i < 100; i++) {
      const { rows: [{ n }] } = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1", [database]);
      if (n === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin.end();
    await rm(dataDir, { recursive: true, force: true });
  });
  await migratePool.query("CREATE SCHEMA vetscribe");
  const { rows: [{ name }] } = await migratePool.query("SELECT current_user AS name");
  await migratePostgres({ pool: migratePool, schema: "vetscribe", appRole: name });
  await migratePool.end();
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json"),
    authority: createPostgresAuthority({ connectionString: url.toString(), schema: "vetscribe" }) });
  let first;
  try {
    await store.bindClinic("north");
    await store.upsertPatient(patient("p1"));
    first = await store.snapshot("scheduled");
    await store.upsertPatient(patient("p2"));
  } finally { await store.close(); }

  // Limit the CLI pool so parallel tests do not exhaust PostgreSQL connections.
  const env = { VET_STORAGE: "postgres", DATABASE_URL: url.toString(), VET_PG_POOL_MAX: "2" };
  const listed = await cli(["list-snapshots", "--data-dir", dataDir], env);
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`^${first}  \\S+  scheduled  1 patients, 0 visits$`, "m"));
  const restored = await cli(["restore", first, "--data-dir", dataDir], env);
  assert.equal(restored.code, 0, restored.stderr);
  assert.match(restored.stdout, /previous state saved as snapshot \S+/);
  const verifyPool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  try {
    const { rows } = await verifyPool.query("SELECT data->>'name' AS id FROM vetscribe.records WHERE collection = 'patients' ORDER BY position");
    assert.deepEqual(rows.map((r) => r.id), ["p1"]);
    const snapshots = await verifyPool.query("SELECT trigger FROM vetscribe.snapshots ORDER BY id");
    assert.deepEqual(snapshots.rows.map((r) => r.trigger), ["scheduled", "before-restore"]);
  } finally {
    await verifyPool.end();
  }
  assert.deepEqual(await readdir(dataDir).then((n) => n.filter((x) => x !== "backups")), [], "no clinic files on PostgreSQL");
});
