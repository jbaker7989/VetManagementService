import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import pg from "pg";
import { createPostgresAuthority, migratePostgres } from "../lib/storage/postgresAuthority.js";

test("HA-06 AC1/AC3: a compatible N reader serves reads and writes after N+1; unsafe versions and drift fail", {
  skip: !process.env.VET_PG_TEST_URL,
}, async (t) => {
  const suffix = randomUUID().replaceAll("-", "");
  const schema = `vet_${suffix}`;
  const appRole = `app_${suffix}`;
  const connectionString = process.env.VET_PG_TEST_URL;
  const pool = new pg.Pool({ connectionString });
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-ha06-migrations-"));
  const shipped = new URL("../lib/storage/migrations/pg/", import.meta.url);
  await cp(shipped, directory, { recursive: true });
  t.after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.query(`DROP ROLE IF EXISTS ${appRole}`);
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  await pool.query(`CREATE SCHEMA ${schema}`);
  await pool.query(`CREATE ROLE ${appRole} NOLOGIN`);
  const make = (appVersion, migrationsDir = shipped) => {
    const rolePool = new pg.Pool({ connectionString, options: `-c role=${appRole}` });
    const authority = createPostgresAuthority({ pool: rolePool, schema, migrationsDir, appVersion });
    t.after(() => authority.close());
    return authority;
  };
  const previous = make("1.0.0");
  await migratePostgres({ pool, schema, appRole });
  await previous.ready();
  await previous.write((tx) => tx.setMeta("ha06", "before"));
  await writeFile(path.join(directory, "990-synthetic-expansion.sql"),
    "-- min-app-version: 1.0.0\nCREATE TABLE synthetic_expansion (id text);\n");
  const apply = () => migratePostgres({ pool, schema, appRole, migrationsDir: directory, appVersion: "1.1.0" });
  await Promise.all([apply(), apply()]);
  assert.equal(await make("1.0.0").read((tx) => tx.getMeta("ha06")), "before");
  await previous.ready();
  await previous.write((tx) => tx.setMeta("ha06", "after"));
  assert.equal(await make("1.1.0", directory).read((tx) => tx.getMeta("ha06")), "after");
  await assert.rejects(make("0.9.0").ready(), { code: "SCHEMA_APP_VERSION_UNSUPPORTED" });
  assert.deepEqual((await pool.query(`SELECT min_app_version, applied_app_version FROM ${schema}.schema_migrations WHERE version = '990-synthetic-expansion.sql'`)).rows,
    [{ min_app_version: "1.0.0", applied_app_version: "1.1.0" }]);
  const known = (await readdir(shipped)).sort()[0];
  await pool.query(`UPDATE ${schema}.schema_migrations SET checksum = 'changed' WHERE version = $1`, [known]);
  await assert.rejects(make("1.0.0").ready(), (error) => error.code === "STORAGE_UNAVAILABLE" && /checksum/.test(error.cause.message));
  await assert.rejects(apply(), /checksum/);
});
