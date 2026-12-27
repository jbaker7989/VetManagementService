// #238 UNIT: export chooses its backend from VET_STORAGE and VET_MODE, verifies the clinic binding, and on PostgreSQL
// reads only the selected authority. The PostgreSQL driver and adapter are injected fakes (selectAuthority loaders)
// whose authority is a real SQLite authority in a separate directory, so the store crosses the real authority port.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { exportBackend, exportCollections } from "../scripts/export.js";
import { createSqliteAuthority } from "../lib/storage/sqliteAuthority.js";
import { createStore } from "../lib/store.js";
import { PG_PATIENT, SQLITE_PATIENT, exportNames, seed, seedSqlite, sqliteFingerprint, storePaths, tempDir } from "./helpers/exportFixtures.js";

const SECRET = "unit-238-s3cret";
const DATABASE_URL = `postgres://vetscribe_app:${SECRET}@db-238.internal:5432/vetscribe`;
const PG = { VET_STORAGE: "postgres", DATABASE_URL, VET_PG_SSL: "require" };
const leaks = new RegExp(`${SECRET}|db-238\\.internal|vetscribe_app`);

// Fake driver and adapter: the "PostgreSQL" authority is a SQLite authority in pgDir. `fail` makes every
// transaction reject with a driver-style error that carries the connection string.
function fakeLoaders(pgDir, { fail = false, reads = [] } = {}) {
  class Pool { constructor(options) { this.options = options; } on() { return this; } async end() { this.ended = true; } }
  const driverError = () => Object.assign(new Error(`connect ECONNREFUSED ${DATABASE_URL}`), { code: "ECONNREFUSED" });
  let transactions = 0;
  return {
    loadPg: async () => ({ Pool }),
    loadAdapter: async () => ({
      createPostgresAuthority({ pool }) {
        assert.equal(pool.options.connectionString, DATABASE_URL, "the pool is built from the validated DATABASE_URL");
        const inner = createSqliteAuthority({ directory: pgDir, loadLegacy: async () => ({}), migrate: async () => {} });
        return {
          ...inner,
          clockSource: "database",
          ready: async () => { if (fail) throw driverError(); return inner.ready?.(); },
          probeWrite: async () => { if (fail) throw driverError(); return inner.probeWrite(); },
          write: (work, hooks) => fail ? Promise.reject(driverError()) : inner.write(work, hooks),
          // Records which read transaction listed which collection.
          read(work) {
            if (fail) return Promise.reject(driverError());
            const id = ++transactions;
            return inner.read((t) => work(new Proxy(t, { get(target, prop) {
              const value = target[prop];
              if (prop === "listRecords") return (collection, ...rest) => { reads.push({ id, collection }); return value.call(target, collection, ...rest); };
              return typeof value === "function" ? value.bind(target) : value;
            } })));
          },
          close: () => inner.close(),
        };
      },
      postgresHealth: async () => ({ ok: !fail, migrationVersion: null }),
    }),
  };
}

// A data directory holding a historical SQLite clinic and a separate "PostgreSQL" directory with different data.
async function conflicting(t, { clinicId = "north" } = {}) {
  const dataDir = await tempDir(t, "vet-238-data-");
  const pgDir = await tempDir(t, "vet-238-pg-");
  await seedSqlite(dataDir, { name: SQLITE_PATIENT, clinicId });
  const pgState = await seed(createStore(storePaths(pgDir)), { name: PG_PATIENT, clinicId });
  return { dataDir, pgDir, pgState, out: path.join(dataDir, "out"), before: sqliteFingerprint(dataDir) };
}

test("#238 unit (AC1, AC3): exportBackend selects SQLite by default and PostgreSQL only when configured", () => {
  assert.deepEqual(pick(exportBackend({})), { storage: "sqlite", mode: "development", clinicId: null });
  assert.deepEqual(pick(exportBackend({ VET_STORAGE: "sqlite" })), { storage: "sqlite", mode: "development", clinicId: null });
  assert.deepEqual(pick(exportBackend({ VET_STORAGE: " sqlite ", VET_MODE: "development", VET_CLINIC_ID: "north" })), { storage: "sqlite", mode: "development", clinicId: "north" });
  assert.deepEqual(pick(exportBackend(PG)), { storage: "postgres", mode: "development", clinicId: null });
  assert.deepEqual(pick(exportBackend({ ...PG, VET_MODE: "production", VET_CLINIC_ID: "north" })), { storage: "postgres", mode: "production", clinicId: "north" });
  // D3: production SQLite only when VET_STORAGE=sqlite is explicit.
  assert.deepEqual(pick(exportBackend({ VET_STORAGE: "sqlite", VET_MODE: "production", VET_CLINIC_ID: "north" })), { storage: "sqlite", mode: "production", clinicId: "north" });
});

function pick({ storage, mode, clinicId }) { return { storage, mode, clinicId }; }

test("#238 unit (AC2, AC3): exportBackend refuses unsafe or incomplete configurations with fixed, secret-free messages", () => {
  const refusals = [
    [{ VET_MODE: "production", VET_CLINIC_ID: "north" }, /Production export needs VET_STORAGE set to postgres or sqlite/],
    [{ VET_MODE: "production", VET_STORAGE: "sqlite" }, /VET_CLINIC_ID/],
    [{ ...PG, VET_MODE: "production" }, /VET_CLINIC_ID/],
    [{ VET_STORAGE: "sqlite", VET_CLINIC_ID: "not a clinic!" }, /VET_CLINIC_ID/],
    [{ VET_MODE: "staging" }, /VET_MODE/],
    [{ VET_STORAGE: "mysql" }, /VET_STORAGE/],
    [{ VET_STORAGE: "postgres" }, /DATABASE_URL is required/],
    [{ VET_STORAGE: "postgres", DATABASE_URL: `mysql://vetscribe_app:${SECRET}@db-238.internal/x` }, /DATABASE_URL must be/],
    [{ ...PG, VET_PG_SSL: "disable", VET_CLINIC_ID: "north" }, /VET_PG_SSL/],
  ];
  for (const [env, message] of refusals) {
    assert.throws(() => exportBackend(env), (error) => message.test(error.message) && !leaks.test(error.message) && !leaks.test(String(error.stack)), JSON.stringify(Object.keys(env)));
  }
  const selected = exportBackend(PG);
  assert.doesNotMatch(JSON.stringify(selected), leaks, "the selection serialises without the connection string");
});

test("#238 unit (AC1): with PostgreSQL configured, export reads only that authority and never touches the SQLite file", async (t) => {
  const { dataDir, pgDir, pgState, out, before } = await conflicting(t);
  const reads = [];
  const counts = await exportCollections({ dataDir, out }, { env: { ...PG, VET_CLINIC_ID: "north" }, loaders: fakeLoaders(pgDir, { reads }) });
  assert.deepEqual(counts, { patientCount: 1, visitCount: 1 });
  assert.deepEqual(exportNames(out), [PG_PATIENT]);
  assert.deepEqual(sqliteFingerprint(dataDir), before, "the historical SQLite file, WAL and SHM are unchanged; none are created");
  // AC1: both collections in the export come from one read transaction.
  const last = Math.max(...reads.map((entry) => entry.id));
  assert.deepEqual(reads.filter((entry) => entry.id === last).map((entry) => entry.collection).sort(), ["patients", "visits"]);
  const pg = createStore(storePaths(pgDir));
  try {
    const events = await pg.listAuditEvents({ action: "data.exported" });
    assert.deepEqual(events.map((event) => [event.outcome, event.clinicId, event.metadata]), [["success", "north", { patientCount: 1, visitCount: 1, format: "json" }]]);
    assert.deepEqual(await pg.readState(), pgState, "export changed no rows");
  } finally { await pg.close(); }
  const sqlite = createStore(storePaths(dataDir));
  try { assert.deepEqual(await sqlite.listAuditEvents({ action: "data.exported" }), [], "no audit event in the SQLite file"); }
  finally { await sqlite.close(); }
});

test("#238 unit (AC1, AC2): a fresh PostgreSQL volume with no SQLite file exports and creates no SQLite database", async (t) => {
  const dataDir = await tempDir(t, "vet-238-fresh-");
  const pgDir = await tempDir(t, "vet-238-pg-");
  await seed(createStore(storePaths(pgDir)), { name: PG_PATIENT });
  const out = path.join(dataDir, "out");
  await exportCollections({ dataDir, out }, { env: PG, loaders: fakeLoaders(pgDir) });
  assert.deepEqual(exportNames(out), [PG_PATIENT]);
  assert.deepEqual(sqliteFingerprint(dataDir), {}, "no vetscribe.sqlite was created");
});

test("#238 unit (AC2): an unready PostgreSQL authority refuses without files, SQLite access or credentials in the error", async (t) => {
  const { dataDir, pgDir, out, before } = await conflicting(t);
  await assert.rejects(exportCollections({ dataDir, out }, { env: PG, loaders: fakeLoaders(pgDir, { fail: true }) }), (error) => {
    assert.doesNotMatch(`${error.message} ${error.stack} ${JSON.stringify(error)}`, leaks);
    assert.equal(error.cause, undefined, "the driver error (with its connection string) is not attached");
    assert.match(error.message, /not ready/);
    return true;
  });
  assert.equal(existsSync(out), false);
  assert.deepEqual(sqliteFingerprint(dataDir), before);
});

test("#238 unit (AC2): a clinic binding that differs from VET_CLINIC_ID refuses before writing files or audit", async (t) => {
  const { dataDir, pgDir, out, before } = await conflicting(t, { clinicId: "north" });
  await assert.rejects(exportCollections({ dataDir, out }, { env: { ...PG, VET_CLINIC_ID: "south" }, loaders: fakeLoaders(pgDir) }),
    (error) => error.code === "CLINIC_BINDING_MISMATCH" && !/north|south/.test(error.message));
  assert.equal(existsSync(out), false);
  assert.deepEqual(sqliteFingerprint(dataDir), before);
  const pg = createStore(storePaths(pgDir));
  try { assert.deepEqual(await pg.listAuditEvents({ action: "data.exported" }), []); } finally { await pg.close(); }
});

test("#238 unit (AC2): an unbound authority is refused when a clinic is configured, and export never binds it", async (t) => {
  const dataDir = await tempDir(t, "vet-238-data-");
  const pgDir = await tempDir(t, "vet-238-pg-");
  await seed(createStore(storePaths(pgDir)), { name: PG_PATIENT });
  const out = path.join(dataDir, "out");
  await assert.rejects(exportCollections({ dataDir, out }, { env: { ...PG, VET_CLINIC_ID: "north" }, loaders: fakeLoaders(pgDir) }), { code: "CLINIC_BINDING_MISMATCH" });
  assert.equal(existsSync(out), false);
  const pg = createStore(storePaths(pgDir));
  try { assert.equal((await pg.getClinicBinding()).bound, false, "export did not bind the authority"); } finally { await pg.close(); }
});

// V-8: a leftover legacy .clinic-id marker in the data directory must not let export bind an unbound authority.
// #209: export ignores the marker (only `npm run migrate:legacy-json` reads it): a configured clinic is refused by the
// database binding check; with none configured the unbound clinic exports. Either way nothing binds.
test("#238 unit (AC2, V-8/#209): a leftover .clinic-id marker is ignored; export writes no binding and leaves the marker alone", async (t) => {
  const { readFile, writeFile } = await import("node:fs/promises");
  for (const env of [{ ...PG, VET_CLINIC_ID: "north" }, PG]) {
    const dataDir = await tempDir(t, "vet-238-data-");
    const pgDir = await tempDir(t, "vet-238-pg-");
    await seed(createStore(storePaths(pgDir)), { name: PG_PATIENT }); // unbound
    const marker = path.join(dataDir, ".clinic-id");
    await writeFile(marker, "north\n");
    const out = path.join(dataDir, "out");
    if (env.VET_CLINIC_ID) {
      await assert.rejects(exportCollections({ dataDir, out }, { env, loaders: fakeLoaders(pgDir) }),
        (error) => error.code === "CLINIC_BINDING_MISMATCH" && !/north/.test(error.message));
      assert.equal(existsSync(out), false);
    } else {
      assert.deepEqual(await exportCollections({ dataDir, out }, { env, loaders: fakeLoaders(pgDir) }), { patientCount: 1, visitCount: 1 });
    }
    assert.equal(await readFile(marker, "utf8"), "north\n", "the marker is neither consumed nor rewritten");
    assert.equal(existsSync(`${marker}.migrated`), false);
    const pg = createStore(storePaths(pgDir));
    try { assert.equal((await pg.getClinicBinding()).bound, false, "no binding was written"); } finally { await pg.close(); }
  }
});
