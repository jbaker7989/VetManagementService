import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";

test("HA-06a AC1/AC2: restore the PostgreSQL ledger and data and remove the incompatible expansion", {
  skip: !process.env.VET_PG_TEST_URL || !process.env.VET_PG_TEST_CONTAINER,
}, async (t) => {
  const { saveRestorePoint, restoreDatabase } = await import("../scripts/db-cutover.js");
  const suffix = randomUUID().replaceAll("-", "");
  const schema = `vet_${suffix}`;
  const appRole = `app_${suffix}`;
  const pool = new pg.Pool({ connectionString: process.env.VET_PG_TEST_URL });
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-cutover-restore-"));
  t.after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.query(`DROP ROLE IF EXISTS ${appRole}`);
    await pool.end();
    await rm(dir, { recursive: true, force: true });
  });
  const run = (tool, args) => spawn("docker", ["exec", "-i", process.env.VET_PG_TEST_CONTAINER, tool, ...args], {
    stdio: ["pipe", "pipe", "ignore"], timeout: 20_000,
  });
  const options = { run, schema, user: "postgres", database: "postgres" };
  const archive = path.join(dir, "restore.dump");
  await pool.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`CREATE ROLE ${appRole} NOLOGIN`);
  await migratePostgres({ pool, schema, appRole });
  await pool.query(`CREATE TABLE ${schema}.synthetic (label text)`);
  await pool.query(`INSERT INTO ${schema}.synthetic VALUES ('before')`);
  const ledger = `SELECT version, checksum FROM ${schema}.schema_migrations ORDER BY version`;
  const original = (await pool.query(ledger)).rows;
  await saveRestorePoint(archive, options);
  assert.equal((await stat(archive)).mode & 0o777, 0o600);
  await pool.query(`ALTER TABLE ${schema}.synthetic RENAME COLUMN label TO changed_label`);
  await pool.query(`CREATE TABLE ${schema}.contract_only (id text)`);
  await pool.query(`UPDATE ${schema}.schema_migrations SET checksum = 'synthetic-drift'`);

  // A bad archive cannot commit the DROP SCHEMA.
  const damaged = path.join(dir, "damaged.dump");
  await writeFile(damaged, "invalid archive");
  await assert.rejects(restoreDatabase(damaged, options), /restore/i);
  assert.deepEqual((await pool.query(`SELECT changed_label FROM ${schema}.synthetic`)).rows, [{ changed_label: "before" }]);

  await restoreDatabase(archive, options);
  assert.deepEqual((await pool.query(ledger)).rows, original);
  assert.deepEqual((await pool.query(`SELECT label FROM ${schema}.synthetic`)).rows, [{ label: "before" }]);
  assert.equal((await pool.query("SELECT to_regclass($1) AS name", [`${schema}.contract_only`])).rows[0].name, null);
});
