// #236 integration: the real configured storage selector (selectAuthority over readStorageConfig with the real loaders,
// which configuredAuthority memoises per process; importing server.js fixes that memo to this process's env) on a
// disposable PostgreSQL 16 database with the real migrations, behind the real store, createApp and the metrics
// collector over HTTP. A real serialization
// failure, forced by a concurrent fixture connection, is retried through the configured authority and counted. The
// reported pool is the app's own pool (its backends are counted in pg_stat_activity by application_name). Closed,
// unreachable and wrong-clinic storage keep the published missing-value contract. VET_PG_TEST_URL is the admin URL of a
// throwaway server; each test creates and drops its own database. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { createApp } from "../server.js";
import { createStore } from "../lib/store.js";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { selectAuthority } from "../lib/storage/select.js";
import { collectOperationalGauges, createMetrics, renderExposition } from "../lib/metrics.js";
import { call, clinicEnv, machine, serve, sha256 } from "./helpers/audit-history.js";

const url = process.env.VET_PG_TEST_URL;
const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const APP_NAME = "vet236app";
const CATALOG = { catalogVersion: "syn-catalog-1", sources: { ecfr: { asOf: "2026-12-01" } } };
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const DB_FAMILY = /^vet_db_(pool_connections|transaction_retries_total)\{/m;
const appEnv = (clinicId = "north") => ({
  ...clinicEnv({ clinicId }),
  VET_API_CLIENTS: JSON.stringify([{ id: "scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"] }]),
  VET_METRICS_ENABLED: "true",
});

// One ordered teardown per test (#241: never drop the database under closing clients). Steps run last-registered
// first, each awaited, so the HTTP server stops, then the store and its pool, then the fixture pool, then the drop.
function teardown(t) {
  const steps = [];
  t.after(async () => {
    let failure;
    for (const step of steps.reverse()) { try { await step(); } catch (error) { failure ??= error; } }
    if (failure) throw failure;
  });
  return (step) => steps.push(step);
}

// pool.end() can resolve before the server has removed each session, and a forced drop then terminates a closing
// client whose late 57P01 pg-pool re-emits on the pool (unhandled without a listener). An ended pool's errors are
// expected and ignored; a live pool's errors still surface.
const tolerant = (pool) => pool.on("error", (error) => { if (!pool.ending) throw error; });
const BACKEND_DEADLINE_MS = 10_000;

// Polls (bounded) until no backend matches; resolves with the count still connected at the deadline (0 = gone).
async function backendsLeft(admin, name, { applicationName = null, deadlineMs = BACKEND_DEADLINE_MS } = {}) {
  const until = Date.now() + deadlineMs;
  for (;;) {
    const { rows: [{ n }] } = await admin.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND ($2::text IS NULL OR application_name = $2) AND pid <> pg_backend_pid()",
      [name, applicationName]);
    if (n === 0 || Date.now() >= until) return n;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function disposableDatabase(defer) {
  const name = `vet_int236_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const admin = tolerant(new pg.Pool({ connectionString: url, max: 1 }));
  await admin.query(`CREATE DATABASE ${name}`);
  const databaseUrl = new URL(url);
  databaseUrl.pathname = `/${name}`;
  const fixture = tolerant(new pg.Pool({ connectionString: databaseUrl.href, max: 1 }));
  // Registered before migrating, so a failed setup still drops the database. It runs after every later step (the
  // server, then the store and its pool), and only drops once no backend is left: no forced termination on success.
  defer(async () => {
    let failure;
    try { await fixture.end(); } catch (error) { failure ??= error; }
    try {
      const left = await backendsLeft(admin, name);
      if (left === 0) await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      else {
        failure ??= new Error(`${left} backend(s) still connected to the disposable database after ${BACKEND_DEADLINE_MS} ms`);
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); // last resort, after the teardown has failed
      }
    } catch (error) { failure ??= error; }
    try { await admin.end(); } catch (error) { failure ??= error; }
    if (failure) throw failure;
  });
  await fixture.query("CREATE SCHEMA vetscribe");
  await migratePostgres({ pool: fixture, schema: "vetscribe", appRole: decodeURIComponent(databaseUrl.username) || "postgres" });
  databaseUrl.searchParams.set("application_name", APP_NAME);
  return { name, admin, fixture, databaseUrl: databaseUrl.href };
}

async function storeOn(defer, authority) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-236-int-"));
  const store = createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), authority });
  defer(async () => { await store.close?.(); await rm(directory, { recursive: true, force: true }); });
  return store;
}

const storageEnv = (databaseUrl) => ({ VET_STORAGE: "postgres", DATABASE_URL: databaseUrl, VET_PG_SSL: "disable", VET_PG_POOL_MAX: "3" });
const scrape = async (base) => {
  const response = await call(base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
  assert.equal(response.status, 200, response.body);
  return response.body;
};

if (url) {
  test("#236 integration AC1/AC2: the configured selector's PostgreSQL authority exports its own pool, a real retry and the database source", { timeout: 60000 }, async (t) => {
    const defer = teardown(t);
    const db = await disposableDatabase(defer);
    const authority = selectAuthority(readStorageConfig(storageEnv(db.databaseUrl)));
    const store = await storeOn(defer, authority);
    await store.upsertPatient({ name: "Synthetic Rex", species: "dog" });

    // A real 40001: the configured authority's SERIALIZABLE write reads a meta row, a fixture connection updates and
    // commits it, then the write updates it. The adapter retries once and counts the retry.
    await authority.write(async (tx) => { await tx.setMeta("syn_236_counter", "0"); });
    let attempts = 0;
    await authority.write(async (tx) => {
      attempts += 1;
      await tx.getMeta("syn_236_counter");
      if (attempts === 1) await db.fixture.query("UPDATE vetscribe.meta SET value = 'fixture' WHERE key = 'syn_236_counter'");
      await tx.setMeta("syn_236_counter", String(attempts));
    });
    assert.equal(attempts, 2, "the conflicting attempt was retried once");

    const running = await serve(createApp({ dataStore: store, metrics: createMetrics(), catalogManifest: CATALOG, env: appEnv() }));
    defer(() => running.close());
    const text = await scrape(running.base);

    assert.match(text, /^# TYPE vet_db_pool_connections gauge$/m);
    assert.match(text, /^# TYPE vet_db_transaction_retries_total counter$/m);
    assert.equal(sample(text, 'vet_metrics_source_up{source="clinic_binding"}'), 1);
    assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 1, "the configured authority's metrics source answered");
    assert.equal(sample(text, 'vet_db_pool_connections{state="max"}'), 3, "VET_PG_POOL_MAX from the configured settings");
    const total = sample(text, 'vet_db_pool_connections{state="total"}');
    assert.ok(total >= 1 && total <= 3, `the pool has opened connections (${total})`);
    assert.ok(sample(text, 'vet_db_pool_connections{state="idle"}') >= 0);
    assert.equal(sample(text, 'vet_db_pool_connections{state="waiting"}'), 0, "a measured zero");
    assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="serialization"}'), 1, "the real retry is counted");
    assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="deadlock"}'), 0);
    const backends = Number((await db.fixture.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1 AND application_name = $2", [db.name, APP_NAME])).rows[0].n);
    assert.equal(total, backends, "the reported pool is the one the store's connections belong to");
    for (const leak of [db.name, APP_NAME, "postgres://", "127.0.0.1", "north", "Synthetic Rex"]) assert.ok(!text.includes(leak), `exposition leaked ${leak}`);

    // A closed configured authority: the source is down and the pool and retry samples are missing, not zero.
    await store.close();
    const closed = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 1000 }));
    assert.equal(sample(closed, 'vet_metrics_source_up{source="database"}'), 0);
    assert.doesNotMatch(closed, DB_FAMILY);
    // The app's sessions leave asynchronously after pool.end(): wait (bounded) rather than sample once.
    const after = await backendsLeft(db.admin, db.name, { applicationName: APP_NAME });
    assert.equal(after, 0, "close drained the one pool and the scrape opened no other");
  });

  test("#236 integration AC2: a PostgreSQL volume bound to another clinic reports no pool or retry samples", { timeout: 60000 }, async (t) => {
    const defer = teardown(t);
    const db = await disposableDatabase(defer);
    const authority = selectAuthority(readStorageConfig(storageEnv(db.databaseUrl)));
    const store = await storeOn(defer, authority);
    await store.bindClinic("south");
    const running = await serve(createApp({ dataStore: store, metrics: createMetrics(), catalogManifest: CATALOG, env: appEnv("north") }));
    defer(() => running.close());
    const text = await scrape(running.base);
    assert.equal(sample(text, 'vet_metrics_source_up{source="clinic_binding"}'), 0);
    assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 0);
    assert.doesNotMatch(text, DB_FAMILY);
    assert.ok(!text.includes("south"));
  });
} else {
  test("#236 integration skipped: set VET_PG_TEST_URL to run the configured selector against a disposable PostgreSQL 16 database", { skip: true }, () => {});
}

test("#236 integration AC2: unreachable configured PostgreSQL storage reports the database source down without connection details", { timeout: 30000 }, async (t) => {
  const secret = "postgres://vet_syn_app:syn-s3cret-pw@127.0.0.1:1/vet_syn_db";
  const defer = teardown(t);
  const authority = selectAuthority(readStorageConfig({ VET_STORAGE: "postgres", DATABASE_URL: secret, VET_PG_SSL: "disable" }));
  const store = await storeOn(defer, authority);
  const running = await serve(createApp({ dataStore: store, metrics: createMetrics(), catalogManifest: CATALOG, env: { ...appEnv(), VET_METRICS_SOURCE_TIMEOUT_MS: "3000" } }));
  defer(() => running.close());
  const text = await scrape(running.base);
  assert.equal(sample(text, 'vet_metrics_source_up{source="clinic_binding"}'), 0, "the binding cannot be verified");
  assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 0);
  assert.doesNotMatch(text, DB_FAMILY);
  assert.ok(!/syn-s3cret-pw|vet_syn_app|vet_syn_db|ECONNREFUSED/.test(text));
});
