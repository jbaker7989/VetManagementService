// #234 end-to-end: the real server.js process on a disposable PostgreSQL 16 database (VET_PG_TEST_URL; a throwaway
// database is created and dropped). test/helpers/pg-pause-hooks.js pauses transactions after BEGIN while a fault file
// exists, so a request's checked-out connection is lost between statements: by the server's
// idle_in_transaction_session_timeout (25P03) and by pg_terminate_backend from a separate fixture connection (57P01).
// The HTTP response is a sanitized 503, the process keeps running, and the next request succeeds. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join(ROOT, "test/helpers/pg-pause-hooks.js");
const url = process.env.VET_PG_TEST_URL;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|PG_PAUSE)/.test(key)));
const DRIVER_TEXT = /25P03|57P01|idle-in-transaction|administrator command|terminat|Connection|not queryable|postgres|vet_e2e234|password/i;

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function disposableDatabase(t) {
  const name = `vet_e2e234_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  t.after(async () => { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); });
  const databaseUrl = new URL(url);
  databaseUrl.pathname = `/${name}`;
  const migrator = new pg.Pool({ connectionString: databaseUrl.href, max: 1 });
  await migrator.query("CREATE SCHEMA vetscribe");
  await migratePostgres({ pool: migrator, schema: "vetscribe", appRole: decodeURIComponent(databaseUrl.username) || "postgres" });
  await migrator.end();
  return { name, admin, databaseUrl };
}

async function startServer(t, { databaseUrl, faultFile }) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-234-e2e-"));
  const memory = path.join(directory, "memory");
  await mkdir(memory);
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", HOOK, path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"],
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000",
      VET_STORAGE: "postgres", DATABASE_URL: databaseUrl, VET_PG_SSL: "disable", VET_PG_POOL_MAX: "3", PG_PAUSE_FILE: faultFile, PG_PAUSE_MS: "1500" }) });
  const server = { child, output: "", url: `http://127.0.0.1:${port}`, exits: [] };
  child.stdout.on("data", (chunk) => { server.output += chunk; });
  child.stderr.on("data", (chunk) => { server.output += chunk; });
  child.once("exit", (code, signal) => server.exits.push({ code, signal }));
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await exited; } await rm(directory, { recursive: true, force: true }); });
  server.get = (route) => fetch(`${server.url}${route}`, { headers: { Origin: server.url, "X-Requested-With": "vet-agent" } });
  for (let i = 0; i < 300; i++) {
    const response = await fetch(`${server.url}/readyz`).catch(() => null);
    if (response?.status === 200) return server;
    if (server.exits.length) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`server not ready\n${server.output.slice(-2000)}`);
}

async function assertSanitizedFailureThenRecovery(server, faultFile, { during } = {}) {
  assert.equal((await server.get("/api/patients")).status, 200, "healthy before the fault");
  await writeFile(faultFile, "armed");
  const pending = server.get("/api/patients");
  if (during) await during(pending);
  const failed = await pending.catch(async (error) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    throw new Error(`request failed (${error.cause?.code ?? error.message}); server exits ${JSON.stringify(server.exits)}\n${server.output.slice(-600)}`);
  });
  const text = await failed.text();
  await rm(faultFile, { force: true });
  assert.equal(failed.status, 503, `the lost connection is a storage-unavailable response (got ${failed.status}: ${text})`);
  assert.deepEqual(Object.keys(JSON.parse(text)), ["error"]);
  assert.doesNotMatch(text, DRIVER_TEXT, "no driver diagnostics in the client response");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(server.exits, [], `the process stays live\n${server.output.slice(-1500)}`);
  assert.equal((await fetch(`${server.url}/livez`)).status, 200);
  const next = await server.get("/api/patients");
  assert.equal(next.status, 200, "a later request succeeds on a fresh connection");
  assert.deepEqual(await next.json(), []);
  assert.equal((await fetch(`${server.url}/readyz`)).status, 200);
}

if (url) {
  test("#234 e2e: a 25P03 idle-in-transaction timeout behind GET /api/patients returns a sanitized 503, the process survives and the next request succeeds", { timeout: 60000 }, async (t) => {
    const db = await disposableDatabase(t);
    db.databaseUrl.searchParams.set("options", "-c idle_in_transaction_session_timeout=300");
    const faultFile = path.join(await mkdtemp(path.join(os.tmpdir(), "vet-234-fault-")), "fault");
    const server = await startServer(t, { databaseUrl: db.databaseUrl.href, faultFile });
    await assertSanitizedFailureThenRecovery(server, faultFile);
    assert.doesNotMatch(server.output, new RegExp(db.name), "no connection details in the log");
  });

  test("#234 e2e: pg_terminate_backend of the request's checked-out connection returns a sanitized 503, the process survives and the next request succeeds", { timeout: 60000 }, async (t) => {
    const db = await disposableDatabase(t);
    const faultFile = path.join(await mkdtemp(path.join(os.tmpdir(), "vet-234-fault-")), "fault");
    const server = await startServer(t, { databaseUrl: db.databaseUrl.href, faultFile });
    const terminated = [];
    await assertSanitizedFailureThenRecovery(server, faultFile, {
      async during(pending) {
        // Terminate every backend paused while armed (a background scheduler transaction may pause first), until the
        // request settles. Each pid is terminated once.
        let settled = false;
        pending.finally(() => { settled = true; }).catch(() => {});
        const done = new Set();
        while (!settled) {
          const pids = existsSync(`${faultFile}.paused`) ? readFileSync(`${faultFile}.paused`, "utf8").trim().split("\n").filter(Boolean).map(Number) : [];
          for (const pid of pids.filter((each) => !done.has(each))) {
            done.add(pid);
            terminated.push((await db.admin.query("SELECT pg_terminate_backend($1) AS ok", [pid])).rows[0].ok);
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
    });
    assert.ok(terminated.length >= 1 && terminated.every(Boolean), "each paused backend was terminated by the fixture connection");
  });
} else {
  test("#234 e2e skipped: set VET_PG_TEST_URL to run server.js against a disposable PostgreSQL 16 database", { skip: true }, () => {});
}
