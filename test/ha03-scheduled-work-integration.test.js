// #179 HA-03 integration: competing stores (each with its own authority connection) against ONE clinic authority, on
// SQLite and on PostgreSQL 16 (VET_PG_TEST_URL; an isolated schema per test). Exactly one eligible owner per interval
// slot for each named job, independent named work, a stale holder fenced at its snapshot write, and a database error
// that claims nothing (AC1, AC3). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createStore } from "../lib/store.js";
import { createScheduler, scheduleLeaseKey } from "../lib/scheduledWork.js";
import { createTempStore, TEST_CLINIC_LOCATION } from "./helpers/app.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";

const I = 600; // interval slot (ms): long enough for three concurrent claims plus a snapshot to commit inside it
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits for the start of a fresh slot (plus a margin), on the authority's own transaction clock.
async function freshSlot(authority) {
  const now = await authority.write((t) => t.now());
  await sleep(I - (now % I) + 40);
}

async function sqliteAuthority(t) {
  const temp = await createTempStore();
  const extra = [];
  t.after(async () => { for (const store of extra) await store.close(); await temp.close(); });
  const open = () => {
    const store = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, clinicLocation: TEST_CLINIC_LOCATION });
    extra.push(store);
    return store;
  };
  // Several connections in ONE process block each other synchronously in BEGIN IMMEDIATE, so in-process replicas
  // tick one after another here; truly concurrent SQLite replicas are separate processes (the test below).
  return { stores: [temp.store, open(), open()], open, sequential: true, directory: path.dirname(temp.patientsPath) };
}

async function postgresAuthority(t) {
  const f = await postgresFactory(t);
  const open = () => createStore({ patientsPath: path.join(f.directory, "patients.json"), visitsPath: path.join(f.directory, "visits.json"), authority: f.make() });
  return { stores: [open(), open(), open()], open, pool: f.pool };
}

const scheduledRows = async (store) => (await store.backups.listSnapshots()).filter((row) => row.trigger === "scheduled");
const edit = (store, i) => store.upsertPatient({ name: `Synthetic Pet ${i}`, species: "dog" }, { source: "test", sessionId: "ha03" });

async function exercise(t, { stores, open, sequential = false }) {
  const all = (replicas, fn) => (sequential ? replicas.reduce(async (acc, r) => [...(await acc), await fn(r)], Promise.resolve([])) : Promise.all(replicas.map(fn)));
  for (const store of stores) await store.bindClinic("north");
  const replicas = stores.map((store) => ({ store, scheduler: createScheduler({ authority: store.authority, clinicId: "north" }) }));
  const authority = stores[0].authority;
  const snapshotWork = (store, scheduler) => (claim) => store.snapshot("scheduled", { fence: (tx) => scheduler.fence(tx, claim) });

  // AC1: three competing replicas tick in the same slot; exactly one claims, takes the snapshot, and the others skip.
  for (let round = 0; round < 3; round++) {
    await freshSlot(authority);
    await edit(stores[round], round);
    const results = await all(replicas, ({ store, scheduler }) => scheduler.tick("scheduled-snapshot", I, snapshotWork(store, scheduler)));
    assert.deepEqual(results.map((r) => r.status).sort(), ["ran", "skipped", "skipped"], `round ${round}: one owner`);
    // Independent named work in the same slot: each job has its own lease and its own single owner.
    for (const name of ["expired-sweep", "catalog-refresh"]) {
      const ran = await all(replicas, ({ scheduler }) => scheduler.tick(name, I, async (claim) => scheduler.check(claim)));
      assert.equal(ran.filter((r) => r.status === "ran").length, 1, `round ${round}: one ${name} owner`);
    }
  }
  assert.equal((await scheduledRows(stores[0])).length, 3, "one scheduled snapshot per interval");
  const leases = await authority.read(async (tx) => Promise.all(["scheduled-snapshot", "expired-sweep", "catalog-refresh"]
    .map((name) => tx.getLease("schedule", scheduleLeaseKey("north", name)))));
  assert.deepEqual(leases.map((row) => row.fence), [3, 3, 3], "durable claims: one fence step per interval per job");

  // AC3: A claims a slot and stalls past its end; B takes over the next slot; A returns and is fenced at its write.
  await freshSlot(authority);
  const [a, b] = replicas;
  let release;
  const stalled = new Promise((resolve) => { release = resolve; });
  const before = (await scheduledRows(stores[0])).length;
  const staleTick = a.scheduler.tick("scheduled-snapshot", I, async (claim) => {
    await stalled;
    await edit(a.store, "stale");
    return a.store.snapshot("scheduled", { fence: (tx) => a.scheduler.fence(tx, claim) });
  });
  await sleep(I); // A's slot ends while it is paused
  await edit(b.store, "takeover");
  const takeover = await b.scheduler.tick("scheduled-snapshot", I, snapshotWork(b.store, b.scheduler));
  assert.equal(takeover.status, "ran", "another replica takes over within one interval");
  release();
  assert.equal((await staleTick).status, "fenced");
  assert.equal((await scheduledRows(stores[0])).length, before + 1, "the stale holder wrote no snapshot");

  // AC3: a replica whose database connection fails claims nothing and runs nothing; the others are unaffected.
  // (SQLite reopens a closed file on demand, so the failing connection is a write that throws a driver error.)
  const failing = { ...open().authority, write: async () => { throw Object.assign(new Error("synthetic connection reset"), { code: "ECONNRESET" }); } };
  const offline = createScheduler({ authority: failing, clinicId: "north" });
  await freshSlot(authority);
  let offlineRan = false;
  await assert.rejects(offline.tick("expired-sweep", I, async () => { offlineRan = true; }), /synthetic connection reset/);
  assert.equal(offlineRan, false, "no work without a claim");
  assert.equal((await replicas[2].scheduler.tick("expired-sweep", I, async () => {})).status, "ran", "a healthy replica still claims the slot");
}

test("HA-03 integration (SQLite): competing stores on one clinic file have one owner per slot for each named job", { timeout: 60000 }, async (t) => {
  await exercise(t, await sqliteAuthority(t));
});

test("HA-03 integration (SQLite): three real processes ticking one clinic file concurrently never share a slot", { timeout: 60000 }, async (t) => {
  const { directory, stores } = await sqliteAuthority(t);
  await stores[0].bindClinic("north");
  await stores[0].close();
  const child = () => {
    const proc = spawn(process.execPath, [path.join(import.meta.dirname, "helpers", "ha03-tick-child.js"), directory, "expired-sweep", "400", "24"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; let err = "";
    proc.stdout.on("data", (c) => { out += c; });
    proc.stderr.on("data", (c) => { err += c; });
    return once(proc, "exit").then(([code]) => { assert.equal(code, 0, err.slice(0, 500)); return JSON.parse(out).ran; });
  };
  const runs = await Promise.all([child(), child(), child()]);
  const slots = runs.flat();
  assert.equal(new Set(slots).size, slots.length, "no slot ran twice across processes");
  const span = Math.max(...slots) - Math.min(...slots) + 1;
  assert.ok(slots.length >= span - 1, `every slot between the first and last claim ran (${slots.length} of ${span})`);
});

test("HA-03 integration (PostgreSQL): competing stores on one schema have one owner per slot for each named job", {
  timeout: 60000, skip: process.env.VET_PG_TEST_URL ? false : "set VET_PG_TEST_URL to run against PostgreSQL 16",
}, async (t) => {
  await exercise(t, await postgresAuthority(t));
});
