// #136 DB-03 end-to-end: the real server.js and scripts/db-migrate.js processes with VET_STORAGE=postgres.
// test/helpers/fake-pg-hooks.js swaps only the pg driver and the K2 adapter (a fake pool over a real
// SQLite authority); configuration, selection, readiness, the migration job and shutdown are all real.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { once } from "node:events";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS = path.join(ROOT, "test/helpers/fake-pg-hooks.js");
const SECRET = "e2e-s3cret-pw";
const DATABASE_URL = `postgres://vetscribe_app:${SECRET}@db.internal:5432/vetscribe`;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_)/.test(key)));

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function workspace(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-136-e2e-"));
  const memory = path.join(directory, "memory");
  const database = path.join(directory, "database");
  await mkdir(memory);
  await mkdir(database);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, memory, database };
}

function run(script, { cwd, env, hooks = true }) {
  const child = spawn(process.execPath, [...(hooks ? ["--import", HOOKS] : []), path.join(ROOT, script)], { cwd, env: devServerEnv(env), stdio: ["ignore", "pipe", "pipe"] });
  const result = { child, output: "" };
  child.stdout.on("data", (chunk) => { result.output += chunk; });
  child.stderr.on("data", (chunk) => { result.output += chunk; });
  result.exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return result;
}

async function until(check, label, tries = 300) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("AC4/AC7: server on postgres reports database readiness, keeps /livez independent, and drains the pool on SIGTERM", async (t) => {
  const w = await workspace(t);
  const port = await freePort();
  const server = run("server.js", { cwd: w.directory, env: {
    ...cleanEnv(), VET_DATA_DIR: w.memory, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000",
    VET_STORAGE: "postgres", DATABASE_URL, VET_PG_POOL_MAX: "3", VET_PG_STATEMENT_TIMEOUT_MS: "2000", VET_PG_SSL: "require", FAKE_PG_DIR: w.database,
  } });
  t.after(() => { if (server.child.exitCode === null) server.child.kill("SIGKILL"); });
  const url = `http://127.0.0.1:${port}`;
  let body;
  await until(async () => {
    const response = await fetch(`${url}/readyz`).catch(() => null);
    if (response?.status !== 200) return false;
    body = await response.json();
    return true;
  }, `server ready\n${server.output}`);
  assert.equal(body.status, "ok");
  assert.deepEqual(body.database, { status: "ok", migrationVersion: "001-authority.sql" });
  assert.deepEqual(await (await fetch(`${url}/livez`)).json(), { status: "ok" });
  assert.match(server.output, /fake-pg: pool max=3 statement_timeout=2000 ssl=\{"rejectUnauthorized":false\}/);
  assert.equal(server.output.match(/fake-pg: pool max/g).length, 1, "the web app opens exactly one pool");
  assert.ok(readdirSync(w.database).length > 0, "the selected authority holds the data");
  assert.ok(!readdirSync(w.memory).some((name) => name.startsWith("vetscribe.sqlite")), "no default SQLite authority in the memory volume");

  server.child.kill("SIGTERM");
  const exit = await server.exited;
  assert.equal(exit.code, 0, server.output);
  const drained = server.output.indexOf("fake-pg: pool drained");
  assert.ok(drained > 0, `pool drained on shutdown\n${server.output}`);
  assert.ok(drained > server.output.indexOf("shutdown: received SIGTERM"), "the pool drains after the listener closes");
  assert.ok(drained < server.output.indexOf("shutdown: complete"), "the pool drains before the process reports completion");
  assert.equal(server.output.match(/fake-pg: pool drained/g).length, 1);
  assert.doesNotMatch(server.output, new RegExp(`${SECRET}|db\\.internal`));
});

test("AC4: an unavailable database fails readiness with no details while /livez stays up", async (t) => {
  const w = await workspace(t);
  const port = await freePort();
  const server = run("server.js", { cwd: w.directory, env: {
    ...cleanEnv(), VET_DATA_DIR: w.memory, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "3000",
    VET_STORAGE: "postgres", DATABASE_URL, FAKE_PG_DIR: w.database, FAKE_PG_HEALTH: "down",
  } });
  t.after(() => { if (server.child.exitCode === null) server.child.kill("SIGKILL"); });
  const url = `http://127.0.0.1:${port}`;
  await until(async () => (await fetch(`${url}/livez`).catch(() => null))?.status === 200, "livez");
  const response = await fetch(`${url}/readyz`);
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text).database, { status: "unavailable", migrationVersion: null });
  assert.doesNotMatch(text, new RegExp(`${SECRET}|db\\.internal|5432`));
  server.child.kill("SIGKILL");
});

test("AC1/AC2: invalid storage settings stop server startup without printing the database URL", async (t) => {
  const w = await workspace(t);
  const cases = [
    [{ VET_STORAGE: "mongo" }, /VET_STORAGE must be sqlite or postgres/],
    [{ VET_STORAGE: "postgres" }, /DATABASE_URL is required when VET_STORAGE is postgres/],
    [{ VET_STORAGE: "postgres", DATABASE_URL, VET_PG_POOL_MAX: "-1" }, /VET_PG_POOL_MAX must be an integer from 1 to 100/],
    [{ VET_STORAGE: "postgres", DATABASE_URL, VET_PG_IDLE_TIMEOUT_MS: "1e999" }, /VET_PG_IDLE_TIMEOUT_MS must be an integer from 1000 to 3600000/],
    [{ VET_STORAGE: "postgres", DATABASE_URL, VET_CLINIC_ID: "north", VET_PG_SSL: "disable" }, /VET_PG_SSL must be require or verify-full when VET_CLINIC_ID is set/],
  ];
  for (const [settings, message] of cases) {
    const port = await freePort();
    const server = run("server.js", { cwd: w.directory, env: { ...cleanEnv(), VET_DATA_DIR: w.memory, HOST: "127.0.0.1", PORT: String(port), FAKE_PG_DIR: w.database, ...settings } });
    t.after(() => { if (server.child.exitCode === null) server.child.kill("SIGKILL"); });
    const exit = await Promise.race([server.exited, new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 15000))]);
    assert.notEqual(exit.timeout, true, `startup was not stopped for ${JSON.stringify(Object.keys(settings))}`);
    assert.notEqual(exit.code, 0);
    assert.match(server.output, message);
    assert.doesNotMatch(server.output, new RegExp(SECRET));
  }
});

test("AC5: npm run db:migrate runs once, drains its pool, and refuses SQLite or leaks nothing on failure", async (t) => {
  const w = await workspace(t);
  const base = { ...cleanEnv(), FAKE_PG_DIR: w.database };
  const ok = run("scripts/db-migrate.js", { cwd: w.directory, env: { ...base, VET_STORAGE: "postgres", DATABASE_URL } });
  assert.equal((await ok.exited).code, 0, ok.output);
  assert.match(ok.output, /fake-pg: migrated schema=vetscribe/);
  assert.match(ok.output, /db:migrate: complete/);
  assert.ok(ok.output.indexOf("fake-pg: pool drained") > ok.output.indexOf("fake-pg: migrated"));

  const sqlite = run("scripts/db-migrate.js", { cwd: w.directory, env: base });
  assert.equal((await sqlite.exited).code, 1);
  assert.match(sqlite.output, /db:migrate requires VET_STORAGE=postgres/);

  const failed = run("scripts/db-migrate.js", { cwd: w.directory, env: { ...base, VET_STORAGE: "postgres", DATABASE_URL, FAKE_PG_MIGRATE_FAIL: "1" } });
  assert.equal((await failed.exited).code, 1);
  assert.match(failed.output, /db:migrate: migration failed \(ECONNREFUSED\)/);
  assert.match(failed.output, /fake-pg: pool drained/);
  assert.doesNotMatch(failed.output, new RegExp(`${SECRET}|db\\.internal`));
});
