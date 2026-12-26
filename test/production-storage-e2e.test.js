// #211 DEP-06 end-to-end through the normal entry point, `node server.js`:
// - production with SQLite (explicit or the default) and valid staff identity refuses before anything listens and
//   leaves the data directory untouched;
// - production on PostgreSQL 16 becomes ready (a disposable postgres:16 container with TLS, because production with a
//   clinic requires VET_PG_SSL=require; generated password, removed afterwards; skipped without Docker);
// - development on SQLite runs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IDENTITY = {
  VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://issuer.example.test",
  VET_OIDC_CLIENT_ID: "client", VET_OIDC_REDIRECT_URI: "https://vet.example.test/auth/callback",
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff", id: "vet", role: "veterinarian" }]),
};
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|NODE_TEST_CONTEXT$)/.test(key)));
const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function workspace(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-211-e2e-"));
  const memory = path.join(directory, "memory");
  await mkdir(memory);
  await writeFile(path.join(memory, "patients.json"), JSON.stringify([{ id: "p1", name: "Synthetic Rex", species: "dog", owner: { name: "Owner" } }]));
  await writeFile(path.join(memory, "visits.json"), "[]");
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, memory };
}

async function snapshot(directory) {
  const out = {};
  for (const name of (await readdir(directory, { recursive: true })).sort()) {
    const info = await stat(path.join(directory, name));
    out[name] = info.isFile() ? [info.size, info.mtimeMs, (await readFile(path.join(directory, name))).toString("base64")] : ["dir", info.mtimeMs];
  }
  return out;
}

function startServer(t, { cwd, env }) {
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd, stdio: ["ignore", "pipe", "pipe"],
    env: { ...cleanEnv(), HOST: "127.0.0.1", SHUTDOWN_TIMEOUT_MS: "5000", ...env } });
  const server = { child, output: "" };
  child.stdout.on("data", (chunk) => { server.output += chunk; });
  child.stderr.on("data", (chunk) => { server.output += chunk; });
  server.exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await server.exited; } });
  return server;
}

async function untilReady(server, url, label) {
  for (let i = 0; i < 400; i++) {
    if (server.child.exitCode !== null) throw new Error(`${label}: exited early\n${server.output}`);
    const response = await fetch(`${url}/readyz`).catch(() => null);
    if (response?.status === 200) return response.json();
    await sleep(50);
  }
  throw new Error(`${label}: not ready\n${server.output.slice(-3000)}`);
}

for (const [label, storage] of [["explicit VET_STORAGE=sqlite", { VET_STORAGE: "sqlite" }], ["the implicit SQLite default", {}]]) {
  test(`e2e AC1: production with ${label} and valid staff identity refuses to start; the data directory is untouched`, async (t) => {
    const w = await workspace(t);
    const before = await snapshot(w.memory);
    const port = await freePort();
    const server = startServer(t, { cwd: w.directory, env: { ...IDENTITY, ...storage, VET_DATA_DIR: w.memory, PORT: String(port) } });
    const timer = setTimeout(() => server.child.kill("SIGKILL"), 30000);
    const { code, signal } = await server.exited;
    clearTimeout(timer);
    assert.equal(signal, null, `exited on its own\n${server.output}`);
    assert.notEqual(code, 0);
    assert.doesNotMatch(server.output, /running at/);
    assert.match(server.output, /VET_STORAGE must be postgres in production/);
    assert.match(server.output, /npm run migrate:sqlite-to-pg/);
    // Only storage is wrong, so only storage is named; one refusal line.
    assert.doesNotMatch(server.output, /VET_CLINIC_ID|VET_OIDC_ISSUER|VET_STAFF_MEMBERS/);
    assert.equal(server.output.trim().split("\n").length, 1, server.output);
    assert.deepEqual(await snapshot(w.memory), before, "no SQLite authority was created or changed");
    assert.equal(await fetch(`http://127.0.0.1:${port}/livez`).catch(() => null), null, "nothing listened");
  });
}

test("e2e AC2: development on SQLite still runs and creates its SQLite authority", async (t) => {
  const w = await workspace(t);
  const port = await freePort();
  const server = startServer(t, { cwd: w.directory, env: { VET_MODE: "development", VET_DATA_DIR: w.memory, PORT: String(port) } });
  const body = await untilReady(server, `http://127.0.0.1:${port}`, "development");
  assert.equal(body.status, "ok");
  assert.match(server.output, /running at/);
  assert.ok((await readdir(w.memory)).includes("vetscribe.sqlite"));
});

// A disposable PostgreSQL 16 with TLS on (the image's self-signed certificate, as in docker-compose.deploy.yml).
async function disposablePostgres(t) {
  const name = `vet-211-pg-${process.pid}-${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  t.after(() => spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore" }));
  execFileSync("docker", ["run", "-d", "--name", name, "--label", "vet-agent-test=211", "-e", `POSTGRES_PASSWORD=${password}`,
    "-p", "127.0.0.1::5432", "postgres:16", "-c", "ssl=on", "-c", "ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem",
    "-c", "ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key"], { stdio: "ignore" });
  const port = execFileSync("docker", ["port", name, "5432/tcp"], { encoding: "utf8" }).trim().split("\n")[0].split(":").pop();
  const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  for (let i = 0; i < 120; i++) {
    const pool = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });
    try { await pool.query("SELECT 1"); await pool.end(); return { url, password }; } catch { await pool.end().catch(() => {}); await sleep(500); }
  }
  throw new Error("disposable PostgreSQL did not become ready");
}

test("e2e AC2: production on PostgreSQL 16 with TLS becomes ready and opens no SQLite file",
  { skip: !hasDocker && "no usable Docker daemon for the disposable PostgreSQL 16 service", timeout: 180000 }, async (t) => {
    const { url, password } = await disposablePostgres(t);
    const owner = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });
    await owner.query("CREATE SCHEMA vetscribe");
    await migratePostgres({ pool: owner, schema: "vetscribe", appRole: "postgres" });
    await owner.end();

    const w = await workspace(t);
    const port = await freePort();
    const server = startServer(t, { cwd: w.directory, env: { ...IDENTITY, VET_DATA_DIR: w.memory, PORT: String(port),
      VET_STORAGE: "postgres", DATABASE_URL: url, VET_PG_SSL: "require", VET_PG_POOL_MAX: "3" } });
    const body = await untilReady(server, `http://127.0.0.1:${port}`, "production on PostgreSQL");
    assert.equal(body.status, "ok");
    assert.equal(body.database.status, "ok");
    assert.ok(!server.output.includes(password), "the URL is never printed");
    assert.doesNotMatch(server.output, /DEVELOPMENT mode/);
    assert.ok(!(await readdir(w.memory)).some((name) => name.startsWith("vetscribe.sqlite")), "no SQLite authority in production");
    server.child.kill("SIGTERM");
    assert.equal((await server.exited).code, 0, `graceful shutdown\n${server.output.slice(-2000)}`);
  });
