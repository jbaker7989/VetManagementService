// #86: timing and retention settings refuse non-integer, zero, negative and out-of-range values at startup
// instead of silently falling back (zero, text) or being accepted (negative: a 1 ms snapshot/recovery loop,
// or a snapshot cap that prunes almost everything). One helper (K1, lib/envConfig.js) parses all of them.
// Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { fileURLToPath } from "node:url";
// Namespace imports so each test fails on its own (not the whole file) before the exports exist.
import * as envConfig from "../lib/envConfig.js";
import * as backupsModule from "../lib/backups.js";
import { createTempStore } from "./helpers/app.js";
import { devServerEnv } from "./helpers/serverEnv.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const positiveIntEnv = (...args) => envConfig.positiveIntEnv(...args);
const intSetting = (...args) => envConfig.intSetting(...args);
const limits = () => envConfig.ENV_LIMITS ?? {};

const BAD = ["-1", "0", "abc", "1e999"];
const MORE_BAD = ["1.5", " 5", "5 ", "+5", "05", "0x10", "1e3", "5\n", "٥", "99999999999999999999"];
// All strict timing and retention settings and their defaults.
const DEFAULTS = {
  BACKUP_INTERVAL_MS: 3600000,
  SHUTDOWN_TIMEOUT_MS: 10000,
  VET_DRAIN_MS: 10000,
  VET_RECOVERY_INTERVAL_MS: 60000,
  APPROVAL_TIMEOUT_MS: 300000,
  BACKUP_MAX_CHANGES: 5000,
  BACKUP_RETENTION_DAYS: 30,
  BACKUP_MAX_SAFETY_SNAPSHOTS: 20,
  BACKUP_MAX_SNAPSHOTS: 1000,
};
const BACKUP_SETTINGS = ["BACKUP_RETENTION_DAYS", "BACKUP_MAX_SAFETY_SNAPSHOTS", "BACKUP_MAX_SNAPSHOTS"];
// Settings read by `node server.js` before it listens (start() defaults, agentSession, createStore).
const SERVER_SETTINGS = ["BACKUP_INTERVAL_MS", "VET_DRAIN_MS", "SHUTDOWN_TIMEOUT_MS", "VET_RECOVERY_INTERVAL_MS", "APPROVAL_TIMEOUT_MS", "BACKUP_MAX_CHANGES"];
const rangeMessage = (name) => {
  const { min, max } = limits()[name];
  return new RegExp(`^${name} must be an integer from ${min} to ${max}$`);
};

// ---------- unit: the K1 helper ----------

test("#86 unit: positiveIntEnv returns the fallback for unset or blank and the integer otherwise", () => {
  for (const env of [{}, { X: undefined }, { X: "" }, { X: "   " }]) assert.equal(positiveIntEnv(env, "X", 42), 42, JSON.stringify(env));
  assert.equal(positiveIntEnv({ X: "7" }, "X", 42), 7);
  assert.equal(positiveIntEnv({ X: "1" }, "X", 42), 1, "min defaults to 1");
  assert.equal(positiveIntEnv({ X: String(Number.MAX_SAFE_INTEGER) }, "X", 42), Number.MAX_SAFE_INTEGER, "max defaults to MAX_SAFE_INTEGER");
  assert.equal(positiveIntEnv({ X: "100" }, "X", 500, { min: 100, max: 1000 }), 100);
  assert.equal(positiveIntEnv({ X: "1000" }, "X", 500, { min: 100, max: 1000 }), 1000);
  assert.equal(positiveIntEnv({ X: "0" }, "X", 5, { min: 0, max: 9 }), 0, "0 is allowed when min is 0");
});

test("#86 unit: positiveIntEnv throws '<name> must be an integer from <min> to <max>' for anything else", () => {
  for (const bad of [...BAD, ...MORE_BAD]) {
    assert.throws(() => positiveIntEnv({ X: bad }, "X", 42), { message: `X must be an integer from 1 to ${Number.MAX_SAFE_INTEGER}` }, JSON.stringify(bad));
  }
  assert.throws(() => positiveIntEnv({ X: "99" }, "X", 500, { min: 100, max: 1000 }), { message: "X must be an integer from 100 to 1000" });
  assert.throws(() => positiveIntEnv({ X: "1001" }, "X", 500, { min: 100, max: 1000 }), { message: "X must be an integer from 100 to 1000" });
  assert.throws(() => positiveIntEnv({ X: "-1" }, "X", 5, { min: 0, max: 9 }), { message: "X must be an integer from 0 to 9" });
});

test("#86 unit: every timing and retention setting rejects -1, 0, abc and 1e999 and accepts unset, blank and its default", () => {
  assert.deepEqual(Object.keys(limits()).sort(), Object.keys(DEFAULTS).sort(), "ENV_LIMITS covers all timing and retention settings");
  for (const [name, fallback] of Object.entries(DEFAULTS)) {
    const { min, max } = limits()[name];
    assert.equal(limits()[name].fallback, fallback, `${name} keeps its default`);
    assert.ok(Number.isSafeInteger(min) && min >= 1 && min <= fallback && fallback <= max, `${name}: ${min} <= ${fallback} <= ${max}`);
    assert.equal(intSetting({}, name), fallback, `${name} unset`);
    assert.equal(intSetting({ [name]: "" }, name), fallback, `${name} blank`);
    assert.equal(intSetting({ [name]: String(fallback) }, name), fallback, `${name} default`);
    assert.equal(intSetting({ [name]: String(min) }, name), min, `${name} min`);
    assert.equal(intSetting({ [name]: String(max) }, name), max, `${name} max`);
    for (const bad of [...BAD, String(max + 1), ...(min > 1 ? [String(min - 1)] : [])]) {
      assert.throws(() => intSetting({ [name]: bad }, name), { message: rangeMessage(name) }, `${name}=${bad}`);
    }
  }
});

test("#86 unit: the timer settings never exceed the largest setTimeout/setInterval delay", () => {
  // Above 2^31-1 ms Node replaces the delay with 1 ms: the same tight loop as a negative value.
  for (const name of ["BACKUP_INTERVAL_MS", "VET_DRAIN_MS", "SHUTDOWN_TIMEOUT_MS", "VET_RECOVERY_INTERVAL_MS", "APPROVAL_TIMEOUT_MS"]) {
    assert.ok(limits()[name].max <= 2 ** 31 - 1, name);
    assert.ok(limits()[name].min >= 100, `${name} has no sub-100 ms loop`);
  }
});

test("#86 unit: the #80 backup settings use the helper's range and keep their 'must be a positive integer' message", () => {
  const backupConfig = (...args) => backupsModule.backupConfig(...args);
  assert.deepEqual(backupConfig({}), { retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 });
  for (const name of BACKUP_SETTINGS) {
    const { max } = limits()[name];
    for (const bad of [...BAD, String(max + 1)]) {
      assert.throws(() => backupConfig({ [name]: bad }), { message: `${name} must be a positive integer from 1 to ${max}` }, `${name}=${bad}`);
    }
    assert.doesNotThrow(() => backupConfig({ [name]: String(max) }));
  }
});

test("#86 unit: .env.example and the README env table document each setting's range", async () => {
  const example = await readFile(path.join(ROOT, ".env.example"), "utf8");
  const readme = await readFile(path.join(ROOT, "README.md"), "utf8");
  for (const name of Object.keys(DEFAULTS)) {
    const { min, max } = limits()[name];
    const lines = example.split("\n");
    const at = lines.findIndex((line) => line.startsWith(`${name}=`));
    assert.ok(at > 0, `${name} in .env.example`);
    assert.match(lines[at - 1], new RegExp(`^#.*\\b${min} to ${max}\\b`), `${name} range comment in .env.example`);
    const row = readme.split("\n").find((line) => line.startsWith(`| \`${name}\` |`));
    assert.ok(row, `${name} README row`);
    assert.match(row, new RegExp(`\\b${min} to ${max}\\b`), `${name} range in README`);
  }
});

// ---------- integration: the real modules read the helper ----------

test("#86 integration: createStore refuses an invalid BACKUP_MAX_CHANGES and rotates the change log at a valid one", async (t) => {
  const saved = process.env.BACKUP_MAX_CHANGES;
  t.after(() => { if (saved === undefined) delete process.env.BACKUP_MAX_CHANGES; else process.env.BACKUP_MAX_CHANGES = saved; });
  for (const bad of BAD) {
    process.env.BACKUP_MAX_CHANGES = bad;
    await assert.rejects(async () => { const temp = await createTempStore(); await temp.close(); }, { message: rangeMessage("BACKUP_MAX_CHANGES") }, bad);
  }
  process.env.BACKUP_MAX_CHANGES = "2";
  const temp = await createTempStore();
  t.after(() => temp.close());
  for (let i = 0; i < 3; i++) await temp.store.upsertPatient({ name: `Pet ${i}`, species: "cat" }, { source: "test", sessionId: "s" });
  assert.ok(existsSync(path.join(temp.directory, "memory", "backups", "changes.1.jsonl")), "a limit of 2 rotates after the second change");
});

function run(args, env = {}, { until, timeoutMs = 20000 } = {}) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: devServerEnv({ PATH: process.env.PATH, HOME: process.env.HOME, ...env }), stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (c) => { stdout += c; if (until?.test(stdout)) child.kill("SIGTERM"); });
  child.stderr.setEncoding("utf8").on("data", (c) => { stderr += c; });
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  return once(child, "close").then(([status, signal]) => { clearTimeout(timer); return { status, signal, stdout, stderr }; });
}

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function pool(items, size, fn) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i]); }
  }));
  return results;
}

test("#86 integration: loading the agent session refuses an invalid APPROVAL_TIMEOUT_MS", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const script = `await import(${JSON.stringify(new URL("../lib/agentSession.js", import.meta.url).href)}); console.log("loaded");`;
  const results = await pool(BAD, 2, (bad) => run(["--input-type=module", "-e", script], { VET_DATA_DIR: path.dirname(temp.patientsPath), APPROVAL_TIMEOUT_MS: bad }));
  results.forEach((result, i) => {
    assert.notEqual(result.status, 0, `APPROVAL_TIMEOUT_MS=${BAD[i]} must fail`);
    assert.match(result.stderr, /APPROVAL_TIMEOUT_MS must be an integer from \d+ to \d+/);
    assert.doesNotMatch(result.stdout, /loaded/);
  });
  const ok = await run(["--input-type=module", "-e", script], { VET_DATA_DIR: path.dirname(temp.patientsPath), APPROVAL_TIMEOUT_MS: "300000" });
  assert.match(ok.stdout, /loaded/, ok.stderr);
});

// ---------- end-to-end: node server.js ----------

test("#86 end-to-end: node server.js refuses to start on -1, 0, abc or 1e999 for every timing and retention setting", { timeout: 240000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  const cases = [...SERVER_SETTINGS, ...BACKUP_SETTINGS].flatMap((name) => BAD.map((value) => [name, value]));
  const results = await pool(cases, 4, async ([name, value]) =>
    run([path.join(ROOT, "server.js")], { VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(await freePort()), [name]: value }, { until: /running at/ }));
  results.forEach((server, i) => {
    const [name, value] = cases[i];
    assert.notEqual(server.status, 0, `${name}=${value} must stop startup`);
    assert.equal(server.signal, null, `${name}=${value} exited on its own`);
    const expected = BACKUP_SETTINGS.includes(name) ? `${name} must be a positive integer from 1 to \\d+` : `${name} must be an integer from \\d+ to \\d+`;
    assert.match(server.stderr, new RegExp(expected), `${name}=${value}`);
    assert.doesNotMatch(server.stdout, /running at/, `${name}=${value}`);
  });
});

test("#86 end-to-end: node server.js starts with every setting blank and with every setting at its documented default", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  for (const settings of [
    Object.fromEntries(Object.keys(DEFAULTS).map((name) => [name, ""])),
    Object.fromEntries(Object.entries(DEFAULTS).map(([name, value]) => [name, String(value)])),
  ]) {
    const server = await run([path.join(ROOT, "server.js")], { VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(await freePort()), ...settings }, { until: /running at/ });
    assert.match(server.stdout, /running at/, server.stderr);
    assert.doesNotMatch(server.stderr, /must be (?:an|a positive) integer/);
  }
  // No snapshot storm: with the default interval nothing scheduled ran during startup.
  const backups = path.join(dataDir, "backups");
  const scheduled = existsSync(backups) ? (await readdir(backups)).filter((f) => f.startsWith("snapshot-")) : [];
  assert.ok(scheduled.length <= 2, `at most the two shutdown snapshots, got ${scheduled.length}`);
});
