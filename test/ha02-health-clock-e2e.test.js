// #178 HA-02 end-to-end: the real server.js process reports which clock decides leases and expiries on GET /health,
// samples the database-to-host skew on PostgreSQL, logs one warning above VET_CLOCK_SKEW_WARN_MS and stays ready.
// The PostgreSQL case needs VET_PG_TEST_URL (a throwaway database is created and dropped). Synthetic data only.
import test from "node:test";
import { devServerEnv } from "./helpers/serverEnv.js";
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
import { migratePostgres } from "../lib/storage/postgresAuthority.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKEW_HOOK = path.join(ROOT, "test/helpers/skewed-host-clock.js");
const SKEW_MS = 5 * 60 * 1000;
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
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-178-e2e-"));
  const memory = path.join(directory, "memory");
  await mkdir(memory);
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", SKEW_HOOK, path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"],
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: memory, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000", VET_RECOVERY_INTERVAL_MS: "200", ...env }) });
  const server = { output: "", url: `http://127.0.0.1:${port}` };
  child.stdout.on("data", (chunk) => { server.output += chunk; });
  child.stderr.on("data", (chunk) => { server.output += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null) { child.kill("SIGTERM"); await exited; } await rm(directory, { recursive: true, force: true }); });
  server.health = async () => { const response = await fetch(`${server.url}/health`).catch(() => null); return response && { status: response.status, body: await response.json() }; };
  server.until = async (check, label) => {
    for (let i = 0; i < 300; i++) { const health = await server.health(); if (health && check(health)) return health; await new Promise((resolve) => setTimeout(resolve, 50)); }
    throw new Error(`timed out waiting for ${label}\n${server.output.slice(-2000)}`);
  };
  return server;
}

test("HA-02 e2e (SQLite): one host decides on its own clock; /health is unchanged and a skewed host stays ready", async (t) => {
  const server = await startServer(t, { HA02_HOST_SKEW_MS: String(SKEW_MS) });
  const health = await server.until((h) => h.status === 200, "server ready");
  assert.deepEqual(Object.keys(health.body).sort(), ["catalog", "status"], "the SQLite readiness body is unchanged (#136)");
  assert.doesNotMatch(server.output, /clock skew/i, "nothing to compare on one host");
});

const url = process.env.VET_PG_TEST_URL;
if (url) {
  test("HA-02 e2e (PostgreSQL): a host 5 minutes fast reports database time and its skew, warns once and stays ready", async (t) => {
    const name = `vet_ha02_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const admin = new pg.Pool({ connectionString: url, max: 1 });
    await admin.query(`CREATE DATABASE ${name}`);
    const databaseUrl = new URL(url);
    databaseUrl.pathname = `/${name}`;
    const migrator = new pg.Pool({ connectionString: databaseUrl.href, max: 1 });
    await migrator.query("CREATE SCHEMA vetscribe");
    await migratePostgres({ pool: migrator, schema: "vetscribe", appRole: databaseUrl.username || "postgres" });
    await migrator.end();
    t.after(async () => { await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end(); });

    const server = await startServer(t, { HA02_HOST_SKEW_MS: String(SKEW_MS), VET_STORAGE: "postgres", DATABASE_URL: databaseUrl.href, VET_PG_SSL: "disable", VET_PG_POOL_MAX: "3" });
    const health = await server.until((h) => h.status === 200 && Number.isFinite(h.body.clock?.skewMs), "a sampled skew");
    assert.equal(health.status, 200, "skew never fails readiness");
    assert.equal(health.body.clock.source, "database");
    assert.ok(Math.abs(health.body.clock.skewMs + SKEW_MS) < 5_000, `dbNow - Date.now() is about -5 minutes (got ${health.body.clock.skewMs})`);
    await new Promise((resolve) => setTimeout(resolve, 800)); // several recovery intervals
    const warnings = server.output.match(/clock skew/gi) ?? [];
    assert.equal(warnings.length, 1, "at most one warning per 10 minutes");
    assert.match(server.output, /clock skew between this host and the database is -\d+ ms/i);
    assert.doesNotMatch(server.output, new RegExp(name), "no connection details in the log");
    const readyz = await (await fetch(`${server.url}/readyz`)).json();
    assert.equal(readyz.clock, undefined, "only /health reports the clock; /readyz is unchanged");
    assert.equal(readyz.status, "ok");
  });
} else {
  test("HA-02 e2e (PostgreSQL) skipped: set VET_PG_TEST_URL to run the skewed-host server against PostgreSQL 16", { skip: true }, () => {});
}
