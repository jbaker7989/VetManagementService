// #236 unit: the lazy PostgreSQL authority returned by the configured storage selector forwards the adapter's pool
// and retry metrics to the collector. The adapter and the pg driver are stubs, so the tests count pools exactly: the
// delegated metrics() reuses the selector's one pool and never builds another. Closed, failed-start and misbound
// authorities and SQLite keep the published missing-value contract (docs/devops/metrics.md). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { selectAuthority } from "../lib/storage/select.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { collectOperationalGauges, renderExposition } from "../lib/metrics.js";

const URL_SECRET = "postgres://vet_syn_app:syn-s3cret-pw@db.syn.internal:5432/vet_syn_db";
const CONFIG = () => readStorageConfig({ VET_STORAGE: "postgres", DATABASE_URL: URL_SECRET, VET_PG_POOL_MAX: "4" });
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const DB_FAMILY = /^vet_db_(pool_connections|transaction_retries_total)\{/m;

// One stub per test. state.metricsCalls counts adapter metrics() reads; pools lists every Pool the driver built.
function stubs({ createError = null, metrics } = {}) {
  const pools = [];
  const state = { metricsCalls: 0, closed: false, created: 0 };
  class Pool {
    constructor(options) { this.options = options; this.totalCount = 2; this.idleCount = 1; this.waitingCount = 0; pools.push(this); }
    on() { return this; }
    async end() { this.ended = true; }
  }
  const loaders = {
    loadPg: async () => ({ default: { Pool } }),
    loadAdapter: async () => ({
      createPostgresAuthority: ({ pool }) => {
        if (createError) throw createError;
        state.created += 1;
        return {
          clockSource: "database",
          ready: async () => {},
          read: async (work) => work({ now: async () => Date.now(), stateStats: async () => ({ total: 0, oldest: null, groups: {} }), listSnapshots: async () => [] }),
          write: async () => {}, probeWrite: async () => {}, acquireLock: async () => ({ release: async () => {} }),
          metrics: () => {
            state.metricsCalls += 1;
            return metrics ?? { pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options.max }, retries: { serialization: 3, deadlock: 1 } };
          },
          close: async () => { state.closed = true; },
        };
      },
      postgresHealth: async () => ({ ok: true, migrationVersion: "006-revision-record-index.sql" }),
    }),
  };
  return { loaders, pools, state };
}

test("#236 unit AC1/AC3: the configured lazy PostgreSQL authority exposes metrics() and delegates to the adapter", async () => {
  const stub = stubs();
  const authority = selectAuthority(CONFIG(), stub.loaders);
  assert.equal(typeof authority.metrics, "function", "the lazy authority exposes metrics() like the adapter it wraps");
  await authority.ready();
  const value = await authority.metrics();
  assert.deepEqual(value, { pool: { total: 2, idle: 1, waiting: 0, max: 4 }, retries: { serialization: 3, deadlock: 1 } });
  assert.equal(stub.state.metricsCalls, 1, "one adapter read per call");
  await authority.close();
});

test("#236 unit AC2/AC3: repeated metrics() reads reuse the selector's one pool and authority", async () => {
  const stub = stubs();
  const authority = selectAuthority(CONFIG(), stub.loaders);
  // A scrape may arrive before the store's first transaction: it opens the same memoised pool the store then uses.
  await authority.metrics();
  await authority.ready();
  for (let i = 0; i < 5; i++) await authority.metrics();
  await Promise.all([authority.metrics(), authority.metrics(), authority.read(async () => {})]);
  assert.equal(stub.pools.length, 1, "metrics never constructs another pool");
  assert.equal(stub.state.created, 1, "metrics never constructs another adapter authority");
  assert.equal(stub.state.metricsCalls, 8);
  await authority.close();
  assert.equal(stub.pools[0].ended, true, "close still drains the one pool");
});

test("#236 unit AC1: the collector reads the configured authority's pool and retry metrics and marks the database source up", async () => {
  const stub = stubs();
  const authority = selectAuthority(CONFIG(), stub.loaders);
  await authority.ready();
  const text = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 500 }));
  assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 1);
  assert.equal(sample(text, 'vet_db_pool_connections{state="total"}'), 2);
  assert.equal(sample(text, 'vet_db_pool_connections{state="idle"}'), 1);
  assert.equal(sample(text, 'vet_db_pool_connections{state="waiting"}'), 0, "a measured zero prints 0");
  assert.equal(sample(text, 'vet_db_pool_connections{state="max"}'), 4);
  assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="serialization"}'), 3);
  assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="deadlock"}'), 1);
  assert.ok(!/syn-s3cret-pw|vet_syn_app|db\.syn\.internal|vet_syn_db/.test(text), "no connection detail in the exposition");
  await authority.close();
});

test("#236 unit AC2: a closed configured authority reports the database source down with no pool or retry samples", async () => {
  const stub = stubs();
  const authority = selectAuthority(CONFIG(), stub.loaders);
  await authority.ready();
  await authority.close();
  await assert.rejects(authority.metrics(), (error) => error.code === "STORAGE_UNAVAILABLE");
  const text = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 500 }));
  assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 0);
  assert.doesNotMatch(text, DB_FAMILY, "missing, not zero");
  assert.match(text, /^# TYPE vet_db_pool_connections gauge$/m, "the family is still declared");
  assert.equal(stub.pools.length, 1, "no pool is opened after close");
});

test("#236 unit AC2: a configured authority that fails to start reports the database source down without error text", async () => {
  const stub = stubs({ createError: Object.assign(new Error(`connect failed for ${URL_SECRET}`), { code: "ECONNREFUSED" }) });
  const authority = selectAuthority(CONFIG(), stub.loaders);
  await assert.rejects(authority.metrics(), (error) => error.code === "STORAGE_UNAVAILABLE" && !String(error.message).includes("syn-s3cret-pw"));
  const text = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 500 }));
  assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 0);
  assert.doesNotMatch(text, DB_FAMILY);
  assert.ok(!text.includes("syn-s3cret-pw") && !text.includes("ECONNREFUSED"));
  assert.ok(stub.pools.every((pool) => pool.ended), "the failed start's pool is drained");
});

test("#236 unit AC2: an unverified clinic binding never reads the configured authority's metrics", async () => {
  const stub = stubs();
  const authority = selectAuthority(CONFIG(), stub.loaders);
  await authority.ready();
  const text = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 500, binding: async () => { throw new Error("clinic mismatch"); } }));
  assert.equal(sample(text, 'vet_metrics_source_up{source="clinic_binding"}'), 0);
  assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 0);
  assert.doesNotMatch(text, DB_FAMILY);
  assert.equal(stub.state.metricsCalls, 0, "the misbound volume's pool is not read");
  await authority.close();
});

test("#236 unit AC2: SQLite selects no authority, so the collector reports no database source and no vet_db samples", async () => {
  assert.equal(selectAuthority(readStorageConfig({})), undefined);
  assert.equal(selectAuthority(readStorageConfig({ VET_STORAGE: "sqlite" })), undefined);
  const sqliteLike = { read: async (work) => work({ now: async () => Date.now(), stateStats: async () => ({ total: 0, oldest: null, groups: {} }), listSnapshots: async () => [] }) };
  const text = renderExposition(await collectOperationalGauges({ authority: sqliteLike, timeoutMs: 500 }));
  assert.ok(!/source="database"/.test(text), "no database source on SQLite");
  assert.doesNotMatch(text, DB_FAMILY);
});
