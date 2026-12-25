// #136 DB-03 unit: storage settings (K4), PostgreSQL selection and pool drain, in isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { readStorageConfig, pgPoolOptions } from "../lib/storage/config.js";
import { selectAuthority, databaseReadiness } from "../lib/storage/select.js";

const URL_SECRET = "postgres://vetscribe_app:s3cret-pw@db.internal:5432/vetscribe";
const pg = (extra = {}) => ({ VET_STORAGE: "postgres", DATABASE_URL: URL_SECRET, ...extra });

test("AC1: defaults to SQLite with documented PostgreSQL defaults", () => {
  for (const env of [{}, { VET_STORAGE: "" }, { VET_STORAGE: "  " }, { VET_STORAGE: "sqlite" }]) {
    assert.equal(readStorageConfig(env).storage, "sqlite");
  }
  const config = readStorageConfig(pg());
  assert.equal(config.storage, "postgres");
  assert.equal(config.databaseUrl, URL_SECRET);
  assert.deepEqual({ poolMax: config.poolMax, statementTimeoutMs: config.statementTimeoutMs, idleTimeoutMs: config.idleTimeoutMs, ssl: config.ssl },
    { poolMax: 10, statementTimeoutMs: 30000, idleTimeoutMs: 30000, ssl: null });
});

test("AC1: VET_STORAGE accepts only sqlite or postgres", () => {
  for (const value of ["mysql", "Postgres", "pg", "sqlite3"]) {
    assert.throws(() => readStorageConfig({ VET_STORAGE: value }), { message: "VET_STORAGE must be sqlite or postgres" });
  }
});

test("AC1: DATABASE_URL is required for postgres and its value never appears in errors or inspection", () => {
  assert.throws(() => readStorageConfig({ VET_STORAGE: "postgres" }), { message: "DATABASE_URL is required when VET_STORAGE is postgres" });
  assert.throws(() => readStorageConfig(pg({ DATABASE_URL: "  " })), { message: "DATABASE_URL is required when VET_STORAGE is postgres" });
  for (const bad of ["mysql://u:s3cret-pw@h/db", "not a url s3cret-pw", "postgres://", "http://u:s3cret-pw@h/db"]) {
    assert.throws(() => readStorageConfig(pg({ DATABASE_URL: bad })), (error) => {
      assert.equal(error.message, "DATABASE_URL must be a postgres:// or postgresql:// URL with a host");
      assert.doesNotMatch(error.message + (error.stack ?? ""), /s3cret-pw/);
      return true;
    });
  }
  assert.equal(readStorageConfig(pg({ DATABASE_URL: "postgresql://h/db" })).databaseUrl, "postgresql://h/db");
  const config = readStorageConfig(pg());
  for (const shown of [JSON.stringify(config), inspect(config, { depth: 5 }), String(Object.keys(config))]) {
    assert.doesNotMatch(shown, /s3cret-pw|db\.internal/);
  }
  // SQLite ignores DATABASE_URL entirely.
  assert.equal(readStorageConfig({ DATABASE_URL: "garbage" }).storage, "sqlite");
});

const INTEGER_SETTINGS = [
  ["VET_PG_POOL_MAX", 1, 100, 10, "poolMax"],
  ["VET_PG_STATEMENT_TIMEOUT_MS", 100, 600000, 30000, "statementTimeoutMs"],
  ["VET_PG_IDLE_TIMEOUT_MS", 1000, 3600000, 30000, "idleTimeoutMs"],
];

test("AC1: integer settings follow the #86 rules and stop startup with a fixed message", () => {
  for (const [name, min, max, fallback, key] of INTEGER_SETTINGS) {
    const message = `${name} must be an integer from ${min} to ${max}`;
    for (const bad of ["-1", "0", "abc", "1e999", "1.5", String(min - 1), String(max + 1), "12abc", "0x10"]) {
      assert.throws(() => readStorageConfig(pg({ [name]: bad })), { message }, `${name}=${bad}`);
      // Invalid values stop startup on SQLite too, so a later switch cannot hide a typo.
      assert.throws(() => readStorageConfig({ [name]: bad }), { message }, `sqlite ${name}=${bad}`);
    }
    assert.equal(readStorageConfig(pg({ [name]: "" }))[key], fallback);
    assert.equal(readStorageConfig(pg({ [name]: " " }))[key], fallback);
    assert.equal(readStorageConfig(pg({ [name]: String(min) }))[key], min);
    assert.equal(readStorageConfig(pg({ [name]: String(max) }))[key], max);
    assert.equal(readStorageConfig(pg({ [name]: String(fallback) }))[key], fallback);
  }
});

test("AC1/AC2: VET_PG_SSL modes, and TLS is required with VET_CLINIC_ID", () => {
  for (const mode of ["require", "verify-full", "disable"]) assert.equal(readStorageConfig(pg({ VET_PG_SSL: mode })).ssl, mode);
  for (const bad of ["prefer", "true", "REQUIRE", "verify-ca"]) {
    assert.throws(() => readStorageConfig(pg({ VET_PG_SSL: bad })), { message: "VET_PG_SSL must be require, verify-full or disable" });
  }
  const tlsMessage = { message: "VET_PG_SSL must be require or verify-full when VET_CLINIC_ID is set" };
  assert.throws(() => readStorageConfig(pg({ VET_CLINIC_ID: "clinic-a" })), tlsMessage);
  assert.throws(() => readStorageConfig(pg({ VET_CLINIC_ID: "clinic-a", VET_PG_SSL: "disable" })), tlsMessage);
  assert.equal(readStorageConfig(pg({ VET_CLINIC_ID: "clinic-a", VET_PG_SSL: "require" })).ssl, "require");
  assert.equal(readStorageConfig(pg({ VET_CLINIC_ID: "clinic-a", VET_PG_SSL: "verify-full" })).ssl, "verify-full");
  // SQLite clinics are unaffected.
  assert.equal(readStorageConfig({ VET_CLINIC_ID: "clinic-a" }).storage, "sqlite");
  // The URL cannot override or weaken an explicit VET_PG_SSL.
  for (const query of ["sslmode=disable", "ssl=false", "sslrootcert=/tmp/ca.pem", "SSLMODE=disable"]) {
    assert.throws(() => readStorageConfig(pg({ VET_PG_SSL: "require", DATABASE_URL: `${URL_SECRET}?${query}` })),
      { message: "DATABASE_URL must not set ssl options when VET_PG_SSL is set" });
  }
  assert.equal(readStorageConfig(pg({ DATABASE_URL: `${URL_SECRET}?sslmode=require` })).ssl, null);
});

test("AC1/AC2: pool options carry the validated settings and TLS mode", () => {
  const base = readStorageConfig(pg({ VET_PG_POOL_MAX: "7", VET_PG_STATEMENT_TIMEOUT_MS: "1500", VET_PG_IDLE_TIMEOUT_MS: "2000" }));
  assert.deepEqual(pgPoolOptions(base), { connectionString: URL_SECRET, max: 7, statement_timeout: 1500, idleTimeoutMillis: 2000, connectionTimeoutMillis: 5000 });
  assert.deepEqual(pgPoolOptions(readStorageConfig(pg({ VET_PG_SSL: "require" }))).ssl, { rejectUnauthorized: false });
  assert.deepEqual(pgPoolOptions(readStorageConfig(pg({ VET_PG_SSL: "verify-full" }))).ssl, { rejectUnauthorized: true });
  assert.equal(pgPoolOptions(readStorageConfig(pg({ VET_PG_SSL: "disable" }))).ssl, false);
});

// A stub K2 adapter and pg module: records calls; the authority implements the port.
function stubs({ health = { ok: true, migrationVersion: "001-authority.sql" }, failLoad = false } = {}) {
  const calls = [];
  class Pool {
    constructor(options) { this.options = options; this.ended = false; this.ending = false; calls.push(["pool", options]); }
    on(event) { calls.push(["pool.on", event]); return this; }
    async end() { if (this.ending) throw new Error("Called end on pool more than once"); this.ending = true; this.ended = true; calls.push(["pool.end"]); }
  }
  const authority = {
    ready: async () => calls.push(["ready"]),
    read: async (work) => work({ marker: "tx" }),
    write: async (work) => work({ marker: "tx" }),
    probeWrite: async () => calls.push(["probeWrite"]),
    close: async () => calls.push(["authority.close"]),
  };
  const adapter = {
    createPostgresAuthority: (options) => { calls.push(["create", options]); return authority; },
    migratePostgres: async () => {},
    postgresHealth: async (given) => { assert.equal(given, authority); if (health instanceof Error) throw health; return health; },
  };
  const loaders = {
    loadAdapter: async () => { if (failLoad) throw new Error("Cannot find module /secret/path/postgresAuthority.js"); return adapter; },
    loadPg: async () => ({ default: { Pool } }),
  };
  return { calls, loaders, authority };
}

test("AC3: SQLite selects no authority, so the store keeps its default SQLite authority", () => {
  const { calls, loaders } = stubs();
  assert.equal(selectAuthority(readStorageConfig({}), loaders), undefined);
  assert.equal(selectAuthority(readStorageConfig({ VET_STORAGE: "sqlite" }), loaders), undefined);
  assert.deepEqual(calls, []);
});

test("AC3: postgres builds one pool lazily and delegates the full port to the K2 authority", async () => {
  const { calls, loaders } = stubs();
  const authority = selectAuthority(readStorageConfig(pg({ VET_PG_POOL_MAX: "3", VET_PG_SSL: "require" })), loaders);
  for (const method of ["ready", "read", "write", "probeWrite", "close"]) assert.equal(typeof authority[method], "function");
  assert.deepEqual(calls, [], "nothing is loaded or connected before first use");
  assert.equal(await authority.read(async (tx) => tx.marker), "tx");
  assert.equal(await authority.write(async (tx) => tx.marker), "tx");
  await authority.ready();
  await authority.probeWrite();
  const pools = calls.filter(([name]) => name === "pool");
  assert.equal(pools.length, 1);
  assert.deepEqual(pools[0][1], { connectionString: URL_SECRET, max: 3, statement_timeout: 30000, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ssl: { rejectUnauthorized: false } });
  const created = calls.find(([name]) => name === "create")[1];
  assert.equal(created.schema, "vetscribe");
  assert.ok(created.pool, "the adapter receives the configured pool");
  assert.ok(calls.some(([name, event]) => name === "pool.on" && event === "error"), "idle client errors cannot crash the process");
});

test("AC7: close closes the authority, then drains the pool exactly once; later use is refused", async () => {
  const { calls, loaders } = stubs();
  const authority = selectAuthority(readStorageConfig(pg()), loaders);
  await authority.ready();
  await Promise.all([authority.close(), authority.close()]);
  await authority.close();
  const order = calls.map(([name]) => name).filter((name) => ["authority.close", "pool.end"].includes(name));
  assert.deepEqual(order, ["authority.close", "pool.end"]);
  await assert.rejects(authority.read(async () => {}), { code: "STORAGE_UNAVAILABLE" });
  // Closing before first use connects nothing.
  const fresh = stubs();
  await selectAuthority(readStorageConfig(pg()), fresh.loaders).close();
  assert.deepEqual(fresh.calls, []);
});

test("AC4: readiness health is sanitised and adapter failures expose no details", async () => {
  assert.equal(await databaseReadiness(undefined), null);
  const ok = stubs({ health: { ok: true, migrationVersion: "001-authority.sql", host: "db.internal", error: "boom" } });
  assert.deepEqual(await databaseReadiness(selectAuthority(readStorageConfig(pg()), ok.loaders)), { status: "ok", migrationVersion: "001-authority.sql" });
  const down = stubs({ health: { ok: false, migrationVersion: null, error: "connect ECONNREFUSED db.internal:5432" } });
  assert.deepEqual(await databaseReadiness(selectAuthority(readStorageConfig(pg()), down.loaders)), { status: "unavailable", migrationVersion: null });
  const thrown = stubs({ health: new Error("password authentication failed for user vetscribe_app") });
  assert.deepEqual(await databaseReadiness(selectAuthority(readStorageConfig(pg()), thrown.loaders)), { status: "unavailable", migrationVersion: null });
  const odd = stubs({ health: { ok: true, migrationVersion: "postgres://u:s3cret-pw@h/db" } });
  assert.deepEqual(await databaseReadiness(selectAuthority(readStorageConfig(pg()), odd.loaders)), { status: "ok", migrationVersion: null });
  // A missing adapter or driver becomes a generic storage error, never module paths.
  const missing = stubs({ failLoad: true });
  const authority = selectAuthority(readStorageConfig(pg()), missing.loaders);
  await assert.rejects(authority.ready(), (error) => error.code === "STORAGE_UNAVAILABLE" && !/secret|path/.test(error.message));
  assert.deepEqual(await databaseReadiness(authority), { status: "unavailable", migrationVersion: null });
});
