// #237 integration: two overlapping collectOperationalGauges calls share one inflight map (as server.js's scrapes do)
// against a real clinic authority: SQLite always, and PostgreSQL 16 too when VET_PG_TEST_URL names a throwaway
// server (each run creates and drops its own database). The binding is the store's real clinic binding check, held
// behind a test barrier. A healthy held binding is shared and both scrapes report the clinic gauges; a binding held
// past both timeouts reports both down with a single query and no clinic read. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { createStore } from "../lib/store.js";
import { createDurableState } from "../lib/durableState.js";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { selectAuthority } from "../lib/storage/select.js";
import { collectOperationalGauges, renderExposition } from "../lib/metrics.js";
import { createTempStore } from "./helpers/app.js";

const PG_URL = process.env.VET_PG_TEST_URL;
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };
const up = (text, source) => sample(text, `vet_metrics_source_up{source="${source}"}`);
const barrier = () => { let resolve; const promise = new Promise((res) => { resolve = res; }); return { promise, resolve }; };

async function sqliteStore(t) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  return temp.store;
}

// The per-test pool on the throwaway database (migrations and nothing else). Like pg-configured-metrics-integration's
// `tolerant`, it ignores a connection error only once the pool is ending, so a lost connection while in use still fails.
const fixturePool = (connectionString) => {
  const pool = new pg.Pool({ connectionString, max: 1 });
  pool.on("error", (error) => { if (!pool.ending) throw error; });
  return pool;
};

async function postgresStore(t) {
  const name = `vet_int237_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const admin = new pg.Pool({ connectionString: PG_URL, max: 1 });
  admin.on("error", () => {});
  await admin.query(`CREATE DATABASE ${name}`);
  const databaseUrl = new URL(PG_URL);
  databaseUrl.pathname = `/${name}`;
  const fixture = fixturePool(databaseUrl.href);
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-237-int-"));
  let store;
  t.after(async () => {
    await store?.close?.();
    await fixture.end();
    await rm(directory, { recursive: true, force: true });
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });
  await fixture.query("CREATE SCHEMA vetscribe");
  await migratePostgres({ pool: fixture, schema: "vetscribe", appRole: decodeURIComponent(databaseUrl.username) || "postgres" });
  const authority = selectAuthority(readStorageConfig({ VET_STORAGE: "postgres", DATABASE_URL: databaseUrl.href, VET_PG_SSL: "disable", VET_PG_POOL_MAX: "3" }));
  store = createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json"), authority });
  return store;
}

// Durable work the gauges count: one proposal awaiting review and one queued draft job, then a snapshot.
async function seed(store) {
  await store.bindClinic("north");
  const state = createDurableState({ authority: store.authority });
  const at = Date.now();
  await state.put("pending_approvals", { id: "syn-proposal-237", owner: "syn-session-237", ttlMs: 3_600_000,
    data: { tool: "upsert_patient", params: { id: "SYN-PATIENT-237" }, proposedAt: at - 60_000 } });
  await state.put("agent_jobs", { id: "job-syn-237", owner: "open", ttlMs: 3_600_000,
    data: { agentId: "visit-summary", event: "visit.closed", visitId: "SYN-VISIT-237", status: "queued", attempts: 0, queuedAt: at, nextAt: at + 3_600_000 } });
  await store.snapshot("scheduled");
}

// The real authority, counting the aggregate reads the collector starts.
function counted(authority) {
  const calls = { read: 0 };
  return { calls, authority: { clockSource: authority.clockSource, read: (work) => { calls.read += 1; return authority.read(work); } } };
}

const BACKENDS = [["SQLite", sqliteStore], ...(PG_URL ? [["PostgreSQL", postgresStore]] : [])];

// pg-pool's end() resolves once it has asked each idle client to end, before the backend has exited, and the pool keeps
// forwarding that client's errors. The teardown's DROP DATABASE ... WITH (FORCE) can then terminate the closing backend,
// which reports 57P01 ("terminating connection due to administrator command") as a pool 'error' event: with no listener
// it is an uncaught exception that fails whichever test is running (PR #296 CI). No database needed: the event is emitted.
test("237 integration teardown: the fixture pool tolerates the 57P01 its own teardown causes, and still surfaces errors while in use", async () => {
  const terminated = () => Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });
  const ended = fixturePool("postgres://synthetic:synthetic@127.0.0.1:9/synthetic");
  await ended.end();
  assert.doesNotThrow(() => ended.emit("error", terminated()), "an error from a backend closing after end() is part of the teardown");
  const live = fixturePool("postgres://synthetic:synthetic@127.0.0.1:9/synthetic");
  assert.throws(() => live.emit("error", terminated()), /administrator command/, "a pool still in use surfaces a lost connection");
  await live.end();
});

for (const [backend, open] of BACKENDS) {
  test(`237 integration AC1: overlapping scrapes on a real clinic authority share a held healthy binding read and both report the clinic gauges (${backend})`, { timeout: 60_000 }, async (t) => {
    const store = await open(t);
    await seed(store);
    const { calls, authority } = counted(store.authority);

    // One scrape alone: how many clinic reads a single scrape starts.
    const solo = renderExposition(await collectOperationalGauges({ authority, timeoutMs: 10_000, binding: () => store.bindClinic("north") }));
    assert.equal(up(solo, "clinic_binding"), 1);
    const perScrape = calls.read;
    assert.ok(perScrape >= 3, `a scrape reads approvals, jobs and snapshots (${perScrape})`);
    calls.read = 0;

    const inflight = new Map();
    const held = barrier();
    let bindings = 0;
    const binding = () => { bindings += 1; return held.promise.then(() => store.bindClinic("north")); };
    const first = collectOperationalGauges({ authority, inflight, binding, timeoutMs: 10_000 });
    const second = collectOperationalGauges({ authority, inflight, binding, timeoutMs: 10_000 });
    assert.equal(inflight.has("clinic_binding"), true, "the first scrape's binding read is in flight when the second starts");
    held.resolve();
    const texts = [renderExposition(await first), renderExposition(await second)];

    assert.equal(bindings, 1, "one binding read served both scrapes");
    for (const [index, text] of texts.entries()) {
      const name = `scrape ${index + 1}`;
      assert.equal(up(text, "clinic_binding"), 1, `${name}: the healthy clinic is reported up`);
      for (const source of ["approvals", "jobs", "snapshots"]) assert.equal(up(text, source), 1, `${name}: ${source} up`);
      assert.equal(sample(text, "vet_approval_queue_depth"), 1, `${name}: approval queue`);
      assert.ok(sample(text, "vet_approval_queue_oldest_age_seconds") >= 60, `${name}: oldest proposal age`);
      assert.equal(sample(text, 'vet_agent_jobs{state="queued"}'), 1, `${name}: queued job`);
      assert.ok(sample(text, "vet_snapshot_age_seconds") >= 0, `${name}: snapshot age`);
    }
    assert.ok(calls.read <= perScrape, `overlapping scrapes started no more clinic reads than one scrape (${calls.read} of ${perScrape})`);
    assert.equal(inflight.size, 0, "every shared query left the map once settled");
  });

  test(`237 integration AC2: a binding read held past both timeouts reports both scrapes down with one query, and a later scrape reads again once it settles (${backend})`, { timeout: 60_000 }, async (t) => {
    const store = await open(t);
    await seed(store);
    const { calls, authority } = counted(store.authority);
    const inflight = new Map();
    const held = barrier();
    let bindings = 0;
    const binding = () => { bindings += 1; return held.promise.then(() => store.bindClinic("north")); };

    const texts = (await Promise.all([
      collectOperationalGauges({ authority, inflight, binding, timeoutMs: 80 }),
      collectOperationalGauges({ authority, inflight, binding, timeoutMs: 160 }),
    ])).map(renderExposition);
    // A third scrape while the stuck read is still pending also waits its own timeout instead of queueing another.
    texts.push(renderExposition(await collectOperationalGauges({ authority, inflight, binding, timeoutMs: 80 })));
    for (const [index, text] of texts.entries()) {
      const name = `scrape ${index + 1}`;
      assert.equal(up(text, "clinic_binding"), 0, `${name}: binding down`);
      for (const family of ["vet_approval_queue_depth", "vet_agent_jobs", "vet_snapshot_age_seconds"]) {
        assert.doesNotMatch(text, new RegExp(`^${family}(\\{| )`, "m"), `${name}: ${family} missing, not zero`);
      }
    }
    assert.equal(bindings, 1, "only one binding query ran for three scrapes");
    assert.equal(calls.read, 0, "no clinic read without a verified binding (clinic binding remains required)");
    assert.equal(inflight.has("clinic_binding"), true, "the stuck query is still the single flight");

    held.resolve();
    await inflight.get("clinic_binding");
    await new Promise(setImmediate);
    assert.equal(inflight.has("clinic_binding"), false, "cleared once the held read settled");
    const later = renderExposition(await collectOperationalGauges({ authority, inflight, binding, timeoutMs: 10_000 }));
    assert.equal(bindings, 2, "the next scrape after it settled verifies again");
    assert.equal(up(later, "clinic_binding"), 1);
    assert.equal(sample(later, "vet_approval_queue_depth"), 1);
  });

  // Round 21 validation V1: the real store refuses a binding for another clinic. That scrape must not report the
  // clinic reads a verified scrape has in flight on the same authority and inflight map.
  test(`237 integration AC2 (validation V1): a scrape whose real binding check fails reports none of a verified scrape's in-flight clinic reads (${backend})`, { timeout: 60_000 }, async (t) => {
    const store = await open(t);
    await seed(store);
    const held = barrier();
    let reads = 0;
    const authority = { clockSource: store.authority.clockSource, read: async (work) => { reads += 1; await held.promise; return store.authority.read(work); } };
    const inflight = new Map();
    const verified = collectOperationalGauges({ authority, inflight, timeoutMs: 10_000, binding: () => store.bindClinic("north") });
    while (!inflight.has("approvals")) await new Promise(setImmediate);
    const refused = collectOperationalGauges({ authority, inflight, timeoutMs: 10_000, binding: () => store.bindClinic("south") });
    held.resolve();
    const [ok, denied] = [renderExposition(await verified), renderExposition(await refused)];
    assert.equal(up(ok, "clinic_binding"), 1);
    assert.equal(sample(ok, "vet_approval_queue_depth"), 1, "the verified scrape reports the clinic gauges");
    assert.equal(up(denied, "clinic_binding"), 0, "the other clinic's binding is refused");
    for (const family of ["vet_approval_queue_depth", "vet_agent_jobs", "vet_snapshot_age_seconds"]) {
      assert.doesNotMatch(denied, new RegExp(`^${family}(\\{| )`, "m"), `refused scrape: ${family} missing, not zero`);
    }
    assert.equal(reads, 3, "only the verified scrape read the clinic");
  });
}
