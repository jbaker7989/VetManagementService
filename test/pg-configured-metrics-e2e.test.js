// #236 end-to-end: the normal production entry point, `node server.js` with VET_MODE=production, VET_STORAGE=postgres
// and TLS, on a disposable postgres:16 container (generated password, removed afterwards; skipped without Docker). The
// server builds its storage through the configured selector, serves an ordinary read, and the dedicated metrics-read
// credential scrapes /api/metrics. The PostgreSQL pool samples, the retry counters (a measured 0) and the database
// source status are present in the exposition, and no credential, connection detail, clinic, staff or record
// identifier appears there or in the process output. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { call, machine, sha256 } from "./helpers/audit-history.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const METRICS_TOKEN = "metricsScrapeSynthetic_0123456789abcdef";
const READ_TOKEN = "readTokenSynthetic_0123456789abcdefghijkl";
const CLINIC = "syn-clinic-236";
const STAFF_SUB = "oidc|syn-staff-236";
const IDENTITY = {
  VET_MODE: "production", VET_CLINIC_ID: CLINIC, VET_OIDC_ISSUER: "https://issuer.example.test",
  VET_OIDC_CLIENT_ID: "client", VET_OIDC_REDIRECT_URI: "https://clinic.test/auth/callback", ALLOWED_ORIGINS: "https://clinic.test",
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: STAFF_SUB, id: "syn-vet-236", role: "veterinarian" }]),
};
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|SHUTDOWN_|NODE_TEST_CONTEXT$|ALLOWED_ORIGINS$)/.test(key)));
const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sample = (text, line) => { const m = new RegExp(`^${line.replace(/[{}()[\]|.+*?^$\\]/g, "\\$&")} (\\S+)$`, "m").exec(text); return m ? Number(m[1]) : undefined; };

async function freePort() {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// One ordered teardown (#241): steps run last-registered first, each awaited, so the spawned app stops before its
// directory is removed and before its database container, on success and on an assertion failure alike.
function teardown(t) {
  const steps = [];
  t.after(async () => {
    let failure;
    for (const step of steps.reverse()) { try { await step(); } catch (error) { failure ??= error; } }
    if (failure) throw failure;
  });
  return (step) => steps.push(step);
}

// A disposable PostgreSQL 16 with TLS on (the image's self-signed certificate, as in docker-compose.deploy.yml).
async function disposablePostgres(defer) {
  const name = `vet-236-pg-${process.pid}-${randomBytes(4).toString("hex")}`;
  const password = randomBytes(18).toString("hex");
  defer(() => spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore" }));
  execFileSync("docker", ["run", "-d", "--name", name, "--label", "vet-agent-test=236", "-e", `POSTGRES_PASSWORD=${password}`,
    "-p", "127.0.0.1::5432", "postgres:16", "-c", "ssl=on", "-c", "ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem",
    "-c", "ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key"], { stdio: "ignore" });
  const port = execFileSync("docker", ["port", name, "5432/tcp"], { encoding: "utf8" }).trim().split("\n")[0].split(":").pop();
  const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  for (let i = 0; i < 120; i++) {
    const pool = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });
    try { await pool.query("SELECT 1"); await pool.end(); return { url, password, port }; } catch { await pool.end().catch(() => {}); await sleep(500); }
  }
  throw new Error("disposable PostgreSQL did not become ready");
}

test("#236 e2e AC1/AC2: production server.js on configured PostgreSQL exports pool samples, retry counters and the database source without credentials or identifiers",
  { skip: !hasDocker && "no usable Docker daemon for the disposable PostgreSQL 16 service", timeout: 180000 }, async (t) => {
    const defer = teardown(t);
    const { url, password, port: dbPort } = await disposablePostgres(defer);
    const owner = new pg.Pool({ connectionString: url, ssl: { rejectUnauthorized: false }, max: 1 });
    try {
      await owner.query("CREATE SCHEMA vetscribe");
      await migratePostgres({ pool: owner, schema: "vetscribe", appRole: "postgres" });
    } finally { await owner.end(); }

    const directory = await mkdtemp(path.join(os.tmpdir(), "vet-236-e2e-"));
    defer(() => rm(directory, { recursive: true, force: true }));
    const memory = path.join(directory, "memory");
    await mkdir(memory);
    await writeFile(path.join(memory, "patients.json"), "[]");
    await writeFile(path.join(memory, "visits.json"), "[]");
    const port = await freePort();
    const exp = Math.floor(Date.now() / 1000) + 86400;
    const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: directory, stdio: ["ignore", "pipe", "pipe"],
      env: { ...cleanEnv(), ...IDENTITY, HOST: "127.0.0.1", PORT: String(port), SHUTDOWN_TIMEOUT_MS: "5000", VET_DATA_DIR: memory,
        VET_STORAGE: "postgres", DATABASE_URL: url, VET_PG_SSL: "require", VET_PG_POOL_MAX: "3", VET_METRICS_ENABLED: "true",
        VET_API_CLIENTS: JSON.stringify([
          { id: "syn-reader", sha256: sha256(READ_TOKEN), permissions: ["read"], exp },
          { id: "syn-scraper", sha256: sha256(METRICS_TOKEN), permissions: ["metrics-read"], exp },
        ]) } });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    defer(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await exited; } });
    const base = `http://127.0.0.1:${port}`;
    let ready;
    for (let i = 0; i < 400 && !ready; i++) {
      if (child.exitCode !== null) throw new Error(`exited early\n${output}`);
      const response = await fetch(`${base}/readyz`).catch(() => null);
      if (response?.status === 200) ready = await response.json(); else await sleep(50);
    }
    assert.ok(ready, `not ready\n${output.slice(-3000)}`);
    assert.equal(ready.database.status, "ok", "the configured PostgreSQL authority is serving");

    assert.equal((await call(base, "/api/patients", { headers: machine(READ_TOKEN) })).status, 200, "an ordinary read through the pool");
    assert.equal((await call(base, "/api/metrics", { headers: machine(READ_TOKEN) })).status, 403, "only the metrics credential scrapes");
    const scraped = await call(base, "/api/metrics", { headers: machine(METRICS_TOKEN) });
    assert.equal(scraped.status, 200, scraped.body);
    assert.match(scraped.headers["content-type"], /^text\/plain; version=0\.0\.4/);
    const text = scraped.body;

    assert.equal(sample(text, 'vet_metrics_source_up{source="clinic_binding"}'), 1);
    assert.equal(sample(text, 'vet_metrics_source_up{source="database"}'), 1, "the database source answered");
    assert.equal(sample(text, 'vet_db_pool_connections{state="max"}'), 3);
    const total = sample(text, 'vet_db_pool_connections{state="total"}');
    assert.ok(total >= 1 && total <= 3, `the running pool has connections (${total})`);
    assert.ok(sample(text, 'vet_db_pool_connections{state="idle"}') >= 0);
    assert.ok(sample(text, 'vet_db_pool_connections{state="waiting"}') >= 0);
    assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="serialization"}'), 0, "a measured zero, not absent");
    assert.equal(sample(text, 'vet_db_transaction_retries_total{reason="deadlock"}'), 0);
    // Every vet_db_* sample carries only its closed state or reason label.
    for (const line of text.split("\n").filter((each) => each.startsWith("vet_db_"))) {
      assert.match(line, /^vet_db_(pool_connections\{state="(total|idle|waiting|max)"\}|transaction_retries_total\{reason="(serialization|deadlock)"\}) \d+$/, line);
    }
    for (const leak of [password, "postgres://", `:${dbPort}`, "vetscribe", CLINIC, STAFF_SUB, "syn-vet-236", "syn-reader", "syn-scraper", METRICS_TOKEN, READ_TOKEN]) {
      assert.ok(!text.includes(leak), `exposition leaked ${leak === password ? "the database password" : leak}`);
    }
    assert.ok(!output.includes(password) && !output.includes(METRICS_TOKEN), "no credential in the process output");

    child.kill("SIGTERM");
    assert.equal((await exited).code, 0, `graceful shutdown\n${output.slice(-2000)}`);
  });
