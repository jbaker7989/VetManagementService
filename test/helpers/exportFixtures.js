// #238 fixtures: synthetic clinic stores on SQLite and on a throwaway PostgreSQL database, so export tests can seed
// conflicting records ("PostgreSQL patient" against "SQLite patient") and prove which authority was read.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../lib/store.js";

export const PG_PATIENT = "PostgreSQL patient";
export const SQLITE_PATIENT = "SQLite patient";

export const storePaths = (dir) => ({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });

export async function tempDir(t, prefix = "vet-238-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Seeds one patient with one visit through the real store, optionally bound to a clinic, then closes it.
export async function seed(store, { name, clinicId } = {}) {
  try {
    if (clinicId) await store.bindClinic(clinicId);
    const patient = await store.upsertPatient({ name, species: "cat" });
    await store.upsertVisit({ patientId: patient.id });
    return await store.readState();
  } finally { await store.close(); }
}

export const seedSqlite = (dir, options) => seed(createStore(storePaths(dir)), options);

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

// Every SQLite file in a directory (database, WAL, SHM) with its hash: equal before and after proves it was untouched.
export function sqliteFingerprint(dir) {
  return Object.fromEntries(readdirSync(dir).filter((name) => name.startsWith("vetscribe.sqlite")).sort()
    .map((name) => [name, sha256(path.join(dir, name))]));
}

export const readExport = (out, name) => JSON.parse(readFileSync(path.join(out, `${name}.json`), "utf8"));
export const exportNames = (out) => readExport(out, "patients").map((patient) => patient.name);
export const outLeft = (out) => existsSync(out);

// A fresh database on the VET_PG_TEST_URL server, migrated into the fixed "vetscribe" schema that the configured
// authority uses (PG_SCHEMA), with the URL's own user as the app role. Dropped after the test.
export async function throwawayPostgres(t, { migrate = true } = {}) {
  const { default: pg } = await import("pg");
  const { createPostgresAuthority, migratePostgres } = await import("../../lib/storage/postgresAuthority.js");
  const base = process.env.VET_PG_TEST_URL;
  const name = `vet_238_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const admin = new pg.Pool({ connectionString: base, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  const pools = [];
  const pool = () => { const each = new pg.Pool({ connectionString: url.href, max: 2 }); pools.push(each); return each; };
  t.after(async () => {
    for (const each of pools) if (!each.ending) await each.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });
  const sql = pool();
  if (migrate) {
    await sql.query("CREATE SCHEMA vetscribe");
    await migratePostgres({ pool: sql, schema: "vetscribe", appRole: url.username || "postgres" });
  }
  return {
    url: url.href,
    password: decodeURIComponent(url.password),
    host: url.hostname,
    port: url.port,
    database: name,
    sql,
    env: { VET_STORAGE: "postgres", DATABASE_URL: url.href, VET_PG_SSL: "disable" },
    // A store on this database's authority, in its own directory, as a server process would open it.
    store: (dir) => createStore({ ...storePaths(dir), authority: createPostgresAuthority({ pool: pool(), schema: "vetscribe" }) }),
  };
}
