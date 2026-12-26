// #211 DEP-06 integration: the real startup validation, the real storage selector in a fresh process, the real MCP
// server and restore CLI processes, the migration tool and the Compose deployment configuration. A refused start
// leaves the data directory exactly as it was. Synthetic data only; no database connection is opened here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_SQLITE_REFUSED } from "../lib/storage/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PASSWORD = "dep06-integration-pw-9134";
const PG_URL = `postgres://vetscribe_app:${PASSWORD}@db.internal:5432/vetscribe`;
const IDENTITY = {
  VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://issuer.example.test",
  VET_OIDC_CLIENT_ID: "client", VET_OIDC_REDIRECT_URI: "https://vet.example.test/auth/callback",
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff", id: "vet", role: "veterinarian" }]),
};
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|DATABASE_URL$|COMPOSE_|IMAGE_|HOST$|PORT$)/.test(key)));
const hasDocker = spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;

// A data directory with an existing SQLite-era volume: legacy JSON, a marker file and a stand-in authority file.
async function dataDir(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-211-int-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const memory = path.join(directory, "memory");
  await mkdir(path.join(memory, "backups"), { recursive: true });
  await writeFile(path.join(memory, "patients.json"), JSON.stringify([{ id: "p1", name: "Synthetic Rex", species: "dog" }]));
  await writeFile(path.join(memory, "visits.json"), "[]");
  await writeFile(path.join(memory, "vetscribe.sqlite"), "synthetic-authority-bytes");
  return { directory, memory };
}

// Names, sizes, modification times and contents of every entry: "untouched" means all of them are identical.
async function snapshot(directory) {
  const out = {};
  for (const name of (await readdir(directory, { recursive: true })).sort()) {
    const file = path.join(directory, name);
    const info = await stat(file);
    out[name] = info.isFile() ? [info.size, info.mtimeMs, (await readFile(file)).toString("base64")] : ["dir", info.mtimeMs];
  }
  return out;
}

function node(args, { env, cwd = ROOT, timeout = 30000 }) {
  const result = spawnSync(process.execPath, args, { cwd, env: { ...cleanEnv(), ...env }, encoding: "utf8", timeout, input: "" });
  return { status: result.status, signal: result.signal, output: `${result.stdout}${result.stderr}` };
}

const refusedWithPointer = (result, label) => {
  assert.notEqual(result.status, 0, `${label}: must not start\n${result.output}`);
  assert.equal(result.signal, null, `${label}: exited on its own`);
  assert.ok(result.output.includes(PRODUCTION_SQLITE_REFUSED), `${label}: stable message\n${result.output}`);
  assert.ok(!result.output.includes(PASSWORD) && !result.output.includes("db.internal"), `${label}: no URL is printed`);
};

// The process-wide selector, in a fresh process so its one-per-process selection starts clean.
const SELECT = `
  const { configuredAuthority } = await import(${JSON.stringify(path.join(ROOT, "lib/storage/select.js"))});
  try { const authority = configuredAuthority(); console.log("SELECTED " + (authority ? authority.clockSource : "sqlite")); }
  catch (error) { console.log("REFUSED " + error.code + " " + error.message); process.exitCode = 3; }`;

test("integration AC1: the storage selector refuses SQLite in production before any authority is built", async (t) => {
  for (const [label, storage] of [["implicit default", {}], ["blank", { VET_STORAGE: "" }], ["explicit sqlite", { VET_STORAGE: "sqlite", DATABASE_URL: PG_URL }]]) {
    const { memory } = await dataDir(t);
    const before = await snapshot(memory);
    const result = node(["--input-type=module", "-e", SELECT], { env: { ...IDENTITY, VET_DATA_DIR: memory, ...storage } });
    refusedWithPointer(result, label);
    assert.match(result.output, /REFUSED PRODUCTION_STORAGE_REFUSED/);
    assert.deepEqual(await snapshot(memory), before, `${label}: the data directory is untouched`);
  }
});

test("integration AC2: the selector keeps SQLite for development and no mode, and selects PostgreSQL in production", () => {
  for (const env of [{ VET_MODE: "development" }, {}, { VET_MODE: "development", VET_STORAGE: "sqlite" }]) {
    const result = node(["--input-type=module", "-e", SELECT], { env });
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /SELECTED sqlite/);
  }
  // Selection is lazy: nothing connects until the first transaction, so the unreachable host is never contacted.
  const pg = node(["--input-type=module", "-e", SELECT], { env: { ...IDENTITY, VET_STORAGE: "postgres", DATABASE_URL: PG_URL, VET_PG_SSL: "require" } });
  assert.equal(pg.status, 0, pg.output);
  assert.match(pg.output, /SELECTED database/);
  // An invalid VET_MODE is still the existing parser's refusal, without the value.
  const bad = node(["--input-type=module", "-e", SELECT], { env: { VET_MODE: "prod-ish-value" } });
  assert.match(bad.output, /VET_MODE must be development or production/);
  assert.ok(!bad.output.includes("prod-ish-value"));
});

test("integration AC1: the real MCP server refuses SQLite in production, writes nothing and prints one line", async (t) => {
  const { directory, memory } = await dataDir(t);
  const before = await snapshot(memory);
  const result = node([path.join(ROOT, "agent-home/mcp/server.js")], { cwd: directory, env: {
    VET_MODE: "production", VET_CLINIC_ID: "north", VET_MCP_INTEGRATION_ID: "mcp", VET_DATA_DIR: memory, VET_STORAGE: "sqlite", DATABASE_URL: PG_URL,
  } });
  refusedWithPointer(result, "MCP server");
  assert.match(result.output, /^vet-clinic-mcp: refusing to start: /m);
  assert.doesNotMatch(result.output, /\n\s+at /, "no stack trace");
  assert.deepEqual(await snapshot(memory), before);
});

test("integration AC1: the restore CLI refuses SQLite in production and leaves the volume untouched", async (t) => {
  const { memory } = await dataDir(t);
  const before = await snapshot(memory);
  const result = node([path.join(ROOT, "scripts/restore.js"), "list-snapshots", "--data-dir", memory], { env: { VET_MODE: "production", VET_CLINIC_ID: "north" } });
  refusedWithPointer(result, "restore");
  assert.deepEqual(await snapshot(memory), before);
});

test("integration AC1: the migration tool the message points to still runs in production mode", async (t) => {
  const { memory } = await dataDir(t);
  // No --to and no DATABASE_URL: the tool's own usage refusal, not the storage policy, and nothing is opened.
  const result = node([path.join(ROOT, "scripts/migrate-sqlite-to-pg.js"), "--from", path.join(memory, "vetscribe.sqlite"), "--dry-run"],
    { env: { VET_MODE: "production", VET_CLINIC_ID: "north" } });
  assert.match(result.output, /--to <DATABASE_URL> \(or DATABASE_URL\) is required/);
  assert.ok(!result.output.includes(PRODUCTION_SQLITE_REFUSED));
});

async function composeEnv(t, file, env = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-211-compose-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, file), await readFile(path.join(ROOT, file), "utf8"));
  await writeFile(path.join(dir, ".env"), "");
  const result = spawnSync("docker", ["compose", "-f", file, "config", "--format", "json"], {
    cwd: dir, encoding: "utf8", env: { ...cleanEnv(), IMAGE_REPO: "owner/repo", IMAGE_TAG: "sha-abc1234", ...env } });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).services.app.environment;
}

test("integration AC1/AC2: the deploy Compose configuration is refused in production until it selects PostgreSQL; development keeps SQLite",
  { skip: !hasDocker && "docker compose is not available" }, async (t) => {
    const { productionStorageProblems, readStorageConfig } = await import("../lib/storage/config.js");
    // Unchanged default: a development-mode (staging or dev) deploy and the local stack stay on SQLite.
    const devDeploy = await composeEnv(t, "docker-compose.deploy.yml", { VET_MODE: "development" });
    assert.equal(devDeploy.VET_MODE, "development");
    assert.equal(readStorageConfig(devDeploy).storage, "sqlite");
    const local = await composeEnv(t, "docker-compose.yml");
    assert.equal(local.VET_MODE, "development");
    assert.equal(local.VET_STORAGE, "sqlite");
    // The production deploy default resolves to SQLite, which the production runtime refuses with the migration pointer.
    const deploy = await composeEnv(t, "docker-compose.deploy.yml");
    assert.equal(deploy.VET_MODE, "production");
    assert.deepEqual(productionStorageProblems(deploy), [{ variable: "VET_STORAGE", message: PRODUCTION_SQLITE_REFUSED }]);
    // The runbook's production settings pass.
    const configured = await composeEnv(t, "docker-compose.deploy.yml", { VET_STORAGE: "postgres", DATABASE_URL: PG_URL, VET_PG_SSL: "require" });
    assert.equal(configured.VET_STORAGE, "postgres");
    assert.deepEqual(productionStorageProblems({ ...configured, VET_CLINIC_ID: "north" }), []);
  });
