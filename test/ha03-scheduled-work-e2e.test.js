// #179 HA-03 end-to-end: three real `node server.js` processes on ONE PostgreSQL 16 authority (a throwaway database per
// run; VET_PG_TEST_URL). Scheduled snapshots run once per interval for the clinic, not once per replica, with normal
// retention; pausing the holders (SIGSTOP, then SIGCONT as stale holders returning) and killing the last one hands the
// work to another replica within one interval, while the surviving replicas stay ready; the explicit shutdown snapshot
// keeps its own trigger (AC2, AC3). Synthetic data only; no connection details are asserted or logged.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { createStore } from "../lib/store.js";
import { createPostgresAuthority, migratePostgres } from "../lib/storage/postgresAuthority.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const I = 1000; // BACKUP_INTERVAL_MS for the run
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_)/.test(key)));

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startServer(t, env) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-179-e2e-"));
  const memory = path.join(directory, "memory");
  await mkdir(memory);
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"],
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), ...env }) });
  const server = { child, output: "", url: `http://127.0.0.1:${port}` };
  child.stdout.on("data", (chunk) => { server.output += chunk; });
  child.stderr.on("data", (chunk) => { server.output += chunk; });
  server.exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGCONT"); child.kill("SIGKILL"); await server.exited; }
    await rm(directory, { recursive: true, force: true });
  });
  server.ready = async () => (await fetch(`${server.url}/readyz`).catch(() => null))?.status === 200;
  server.untilReady = async () => {
    for (let i = 0; i < 300; i++) { if (await server.ready()) return; await sleep(50); }
    throw new Error(`server not ready\n${server.output.slice(-2000)}`);
  };
  return server;
}

const url = process.env.VET_PG_TEST_URL;
if (url) {
  test("HA-03 e2e (PostgreSQL): three replicas take one scheduled snapshot per interval and hand over on holder loss", { timeout: 120000 }, async (t) => {
    const name = `vet_ha03_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const admin = new pg.Pool({ connectionString: url, max: 1 });
    await admin.query(`CREATE DATABASE ${name}`);
    // A replica paused (SIGSTOP) inside a write transaction would keep the authority's writer lock; the operator setting
    // below makes the database end such a transaction, so the paused holder's write fails and the others continue.
    await admin.query(`ALTER DATABASE ${name} SET idle_in_transaction_session_timeout = '1s'`);
    const databaseUrl = new URL(url);
    databaseUrl.pathname = `/${name}`;
    const migrator = new pg.Pool({ connectionString: databaseUrl.href, max: 1 });
    await migrator.query("CREATE SCHEMA vetscribe");
    await migratePostgres({ pool: migrator, schema: "vetscribe", appRole: databaseUrl.username || "postgres" });
    await migrator.end();
    const work = await mkdtemp(path.join(os.tmpdir(), "vet-179-observer-"));
    // The observer: the same authority, read by the test (and used to make synthetic edits between intervals).
    const observer = createStore({ patientsPath: path.join(work, "patients.json"), visitsPath: path.join(work, "visits.json"),
      authority: createPostgresAuthority({ connectionString: databaseUrl.href, schema: "vetscribe" }) });
    t.after(async () => {
      await observer.close().catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end();
      await rm(work, { recursive: true, force: true });
    });

    const env = { VET_STORAGE: "postgres", DATABASE_URL: databaseUrl.href, VET_PG_SSL: "disable", VET_PG_POOL_MAX: "3",
      BACKUP_INTERVAL_MS: String(I), VET_RECOVERY_INTERVAL_MS: String(I), BACKUP_MAX_SAFETY_SNAPSHOTS: "1", SHUTDOWN_TIMEOUT_MS: "8000" };
    const replicas = [];
    t.after(() => { if (process.env.HA03_DEBUG) for (const [i, r] of replicas.entries()) process.stderr.write(`--- replica ${i}\n${r.output.slice(-3000)}\n`); });
    for (let i = 0; i < 3; i++) replicas.push(await startServer(t, env));
    await Promise.all(replicas.map((r) => r.untilReady()));

    let edits = 0;
    let editing = true;
    const editor = (async () => {
      while (editing) {
        await observer.upsertPatient({ name: `Synthetic Pet ${edits++}`, species: "dog" }, { source: "test", sessionId: "ha03-e2e" });
        await sleep(I / 3);
      }
    })();
    const fence = async () => (await observer.authority.read((tx) => tx.getLease("schedule", "unbound:scheduled-snapshot")))?.fence ?? 0;
    const dbNow = () => observer.authority.write((tx) => tx.now());
    const allSnapshotEvents = () => observer.leaseTransaction((h) => h.events({ action: "system.snapshot", limit: 1000 }));
    const snapshotEvents = async () => (await allSnapshotEvents()).filter((event) => event.outcome === "success");
    // Every claim ends in exactly one of: a success event, a failure event, a fenced holder (logged, no evidence), or a
    // process that died holding it (at most one per dead process, counted by the caller as orphanable).
    const fencedClaims = () => replicas.reduce((n, r) => n + (r.output.match(/scheduled work: scheduled-snapshot fenced/g) ?? []).length, 0);
    // A claim whose snapshot is still committing has no outcome yet: read until the fence is stable around the count.
    // Outcomes never exceed claims (no skipped tick wrote anything).
    const outcomesMatchClaims = async (label, orphanable = 0) => {
      let last;
      for (let i = 0; i < 60; i++) {
        const before = await fence();
        const outcomes = (await allSnapshotEvents()).filter((event) => event.metadata.trigger === "scheduled").length + fencedClaims();
        const after = await fence();
        assert.ok(outcomes <= after, `${label}: ${outcomes} outcomes for ${after} claims`);
        if (before === after && outcomes <= after && outcomes >= after - orphanable) return;
        last = { outcomes, claims: after };
        await sleep(50);
      }
      assert.fail(`${label}: ${JSON.stringify(last)}`);
    };
    const byTrigger = (events, trigger) => events.filter((event) => event.metadata.trigger === trigger);
    const slotsBetween = (from, to) => Math.floor(to / I) - Math.floor(from / I);

    // AC2: one scheduled snapshot per interval for the clinic, not one per replica.
    await sleep(I);
    const [f0, t0] = [await fence(), await dbNow()];
    await sleep(5 * I);
    const [f1, t1] = [await fence(), await dbNow()];
    const elapsed = slotsBetween(t0, t1);
    const inWindow = byTrigger(await snapshotEvents(), "scheduled").filter((event) => Date.parse(event.timestamp) >= t0 && Date.parse(event.timestamp) <= t1);
    assert.ok(inWindow.length <= elapsed + 1, `${inWindow.length} scheduled snapshot events over ${elapsed} intervals (not one per replica)`);
    assert.ok(f1 - f0 <= elapsed + 1 && f1 - f0 >= elapsed - 1, `${f1 - f0} claims over ${elapsed} intervals with three replicas`);
    let events;
    await outcomesMatchClaims("exactly one scheduled snapshot outcome per claimed interval");

    // AC3: pause two replicas (whichever held the work); the third takes over within one interval and stays ready.
    const [a, b, c] = replicas;
    a.child.kill("SIGSTOP"); b.child.kill("SIGSTOP");
    const [f2, t2] = [await fence(), await dbNow()];
    await sleep(3 * I);
    const [f3, t3] = [await fence(), await dbNow()];
    assert.ok(f3 - f2 >= slotsBetween(t2, t3) - 1, `C kept every interval while A and B were paused (${f3 - f2} of ${slotsBetween(t2, t3)})`);
    assert.equal(await c.ready(), true, "the surviving replica stays ready");
    // The paused holders return after their claims expired: a stale holder is fenced, never a second snapshot for an
    // interval. (The database ends a transaction a paused replica left open; the PostgreSQL adapter does not yet handle
    // that error on a checked-out client, so such a replica may exit instead: a lost holder, never a duplicate.)
    a.child.kill("SIGCONT"); b.child.kill("SIGCONT");
    await sleep(2 * I);
    const alive = (r) => r.child.exitCode === null && r.child.signalCode === null;
    // A process that died while holding a claim leaves that one claim without an outcome; nothing else may be missing.
    let orphanable = [a, b].filter((r) => !alive(r)).length;
    await outcomesMatchClaims("returning stale holders are fenced: no second scheduled snapshot for an interval", orphanable);

    // AC3: a fresh replica joins, then the last original holder is killed outright (no shutdown snapshot); a survivor
    // takes over within one interval and every survivor stays ready.
    const d = await startServer(t, env);
    replicas.push(d);
    await d.untilReady();
    c.child.kill("SIGKILL");
    await c.exited;
    orphanable++;
    const [f4, t4] = [await fence(), await dbNow()];
    await sleep(3 * I);
    const [f5, t5] = [await fence(), await dbNow()];
    assert.ok(f5 - f4 >= slotsBetween(t4, t5) - 1, `the work moved to a surviving replica (${f5 - f4} of ${slotsBetween(t4, t5)})`);
    assert.ok(f5 - f4 <= slotsBetween(t4, t5) + 1);
    const survivors = [a, b, d].filter(alive);
    assert.ok(survivors.includes(d));
    for (const replica of survivors) assert.equal(await replica.ready(), true, "surviving replicas stay ready");

    // AC2: the explicit shutdown snapshot is unleased and keeps its trigger; retention keeps scheduled rows in their
    // window and only the newest safety (shutdown) snapshot under BACKUP_MAX_SAFETY_SNAPSHOTS=1.
    editing = false;
    await editor;
    for (const replica of survivors) {
      await observer.upsertPatient({ name: `Synthetic Pet ${edits++}`, species: "dog" }, { source: "test", sessionId: "ha03-e2e" });
      replica.child.kill("SIGTERM");
      const [code] = await replica.exited;
      assert.equal(code, 0, replica.output.slice(-2000));
    }
    events = await snapshotEvents();
    const shutdowns = byTrigger(events, "shutdown");
    assert.equal(shutdowns.length, survivors.length, "each clean stop records its own shutdown snapshot");
    assert.ok(shutdowns.every((event) => event.metadata.recordCount === 1));
    const scheduled = byTrigger(events, "scheduled");
    await outcomesMatchClaims("the shutdown snapshot never took a scheduled claim", orphanable);
    const rows = await observer.backups.listSnapshots();
    assert.equal(rows.filter((row) => row.trigger === "shutdown").length, 1, "safety snapshots are pruned by count");
    const scheduledWrites = scheduled.filter((event) => event.metadata.recordCount === 1);
    assert.ok(scheduled.every((event) => [0, 1].includes(event.metadata.recordCount)),
      "successful scheduled events say whether they wrote a snapshot");
    assert.equal(rows.filter((row) => row.trigger === "scheduled").length, scheduledWrites.length,
      "every successful scheduled write stays inside its age retention window");
    for (const replica of replicas) assert.doesNotMatch(replica.output, new RegExp(name), "no connection details in the log");
  });
} else {
  test("HA-03 e2e (PostgreSQL) skipped: set VET_PG_TEST_URL to run three replicas against PostgreSQL 16", { skip: true }, () => {});
}
