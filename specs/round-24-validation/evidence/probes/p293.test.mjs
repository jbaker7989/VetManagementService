import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, utimes, writeFile, symlink, chmod } from "node:fs/promises";
const ROOT = process.cwd(); // run from the repository root
const { migrateLegacyJson } = await import(ROOT + "/scripts/migrate-legacy-json.js");
const { createStore } = await import(ROOT + "/lib/store.js");
const FIXTURE = path.join(ROOT, "test/fixtures/legacy-json");
const KILL = path.join(ROOT, "test/helpers/killDuringRetention.mjs");
const SLOW = path.join(ROOT, "specs/round-24-validation/evidence/probes/slowRetention.mjs");
const HOUR = 3600e3;
const SQLITE_ENV = { VET_STORAGE: "sqlite", VET_CLINIC_ID: "synthetic-clinic" };
const log = (...a) => console.log("PROBE", ...a);
async function tmp(t, p) { const d = await mkdtemp(path.join(os.tmpdir(), p)); t.after(() => rm(d, { recursive: true, force: true }).catch(() => {})); return d; }
async function source(t) { const d = await tmp(t, "p293-src-"); await cp(FIXTURE, d, { recursive: true, filter: (s) => path.basename(s) !== "README.md" }); return d; }
const names = async (dataDir) => (await readdir(path.join(dataDir, "backups")).catch(() => [])).sort();
function cli(args, env, { pre = [], extra = {} } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [...pre, path.join(ROOT, "scripts/migrate-legacy-json.js"), ...args], { env: { PATH: process.env.PATH, VET_EVAL_API_KEY: "", ...env, ...extra } });
    let out = ""; c.stdout.on("data", (d) => out += d); c.stderr.on("data", (d) => out += d);
    c.on("exit", (code, signal) => resolve({ code, signal, out: out.trim(), ms: Date.now() - started }));
  });
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function pgEnv(t) {
  const { throwawayPostgres } = await import(ROOT + "/test/helpers/exportFixtures.js");
  return throwawayPostgres(t);
}
const backends = [["sqlite", async () => SQLITE_ENV]];
if (process.env.VET_PG_TEST_URL) backends.push(["postgres", async (t) => (await pgEnv(t)).env]);

for (const [kind, envOf] of backends) {
  test(`concurrent: 4 CLI imports at once (${kind})`, { timeout: 120000 }, async (t) => {
    const src = await source(t), dataDir = await tmp(t, "p293-data-"), env = { ...(await envOf(t)), VET_DATA_DIR: dataDir };
    const results = await Promise.all([0, 1, 2, 3].map(() => cli(["--source", src, "--json"], env)));
    for (const r of results) log(kind, "concurrent", r.code, r.ms + "ms", r.out);
    const outcomes = results.map((r) => JSON.parse(r.out.split("\n")[0]).outcome).sort();
    assert.deepEqual(outcomes, ["already_imported", "already_imported", "already_imported", "imported"]);
    const n = await names(dataDir);
    log(kind, "backups after", n.filter((x) => x.startsWith(".")).length, "staging", n.filter((x) => x.startsWith("legacy-import-")).length, "retained");
  });

  for (const after of [1000, 5000, 7000]) {
    test(`rerun ${after} ms after SIGKILL (${kind})`, { timeout: 120000 }, async (t) => {
      const src = await source(t), dataDir = await tmp(t, "p293-data-"), env = { ...(await envOf(t)), VET_DATA_DIR: dataDir };
      const killed = await cli(["--source", src], env, { pre: ["--import", KILL], extra: { VET_TEST_KILL_RETAINING: "changes.jsonl" } });
      assert.equal(killed.signal, "SIGKILL");
      await delay(after);
      const r = await cli(["--source", src, "--json"], env);
      log(kind, `rerun+${after}`, r.code, r.ms + "ms", r.out);
      assert.equal(r.code, 0);
      assert.equal(JSON.parse(r.out).outcome, "imported");
    });
  }

  test(`long retention (>6 s) overlapping a second run (${kind})`, { timeout: 120000 }, async (t) => {
    const src = await source(t), dataDir = await tmp(t, "p293-data-"), env = { ...(await envOf(t)), VET_DATA_DIR: dataDir };
    const first = cli(["--source", src, "--json"], env, { pre: ["--import", SLOW], extra: { VET_PROBE_SLOW_MS: "4000" } });
    await delay(1500);
    const second = await cli(["--source", src, "--json"], env);
    const before = await names(dataDir);
    log(kind, "long-retention second", second.code, second.ms + "ms", second.out, "backups during:", before.length);
    const f = await first;
    log(kind, "long-retention first", f.code, f.ms + "ms", f.out);
    assert.equal(second.code, 2); assert.match(second.out, /IMPORT_IN_PROGRESS/);
    assert.equal(JSON.parse(f.out).outcome, "imported");
    const n = await names(dataDir);
    assert.equal(n.filter((x) => x.startsWith(".")).length, 0, "no staging left");
    assert.equal(n.filter((x) => x.startsWith("legacy-import-")).length, 1, "only the first run retained");
  });
}

test("long write transaction (9 s, in-process first import) overlapping a CLI run (sqlite)", { timeout: 120000 }, async (t) => {
  const src = await source(t), dataDir = await tmp(t, "p293-data-");
  const { readLegacySource } = await import(ROOT + "/lib/storage/legacyImport.js");
  let inTx = false;
  const first = migrateLegacyJson({ source: src, dataDir }, { env: SQLITE_ENV, storeOptions: { hooks: { beforeCommit: async () => { inTx = true; await delay(9000); } } } });
  while (!inTx) await delay(20);
  const second = await cli(["--source", src, "--json"], { ...SQLITE_ENV, VET_DATA_DIR: dataDir });
  log("sqlite long-tx second", second.code, second.ms + "ms", second.out);
  const f = await first.then((r) => r, (e) => ({ error: e.code || String(e) }));
  log("sqlite long-tx first", JSON.stringify({ outcome: f.outcome, error: f.error }));
  const n = await names(dataDir);
  log("sqlite long-tx backups", JSON.stringify(n.map((x) => x.startsWith(".") ? "staging" : x.startsWith("legacy-import-") ? "retained" : x)));
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
  try { log("sqlite long-tx patients", (await store.listPatients()).length); } finally { await store.close(); }
});

test("fs edges: young, symlink, file, permission-denied, nested", async (t) => {
  const src = await source(t), dataDir = await tmp(t, "p293-data-"), outside = await tmp(t, "p293-outside-");
  const b = path.join(dataDir, "backups"); await mkdir(b, { recursive: true });
  const old = new Date(Date.now() - 2 * HOUR);
  const P = ".legacy-import-staging-";
  await mkdir(path.join(b, P + "young")); await utimes(path.join(b, P + "young"), new Date(Date.now() - HOUR / 2), new Date(Date.now() - HOUR / 2));
  await writeFile(path.join(outside, "keep.json"), "[]"); await utimes(outside, old, old);
  await symlink(outside, path.join(b, P + "symlink"));
  await writeFile(path.join(b, P + "file"), "x"); await utimes(path.join(b, P + "file"), old, old);
  await mkdir(path.join(b, P + "denied", "inner"), { recursive: true }); await writeFile(path.join(b, P + "denied", "inner", "x.json"), "[]");
  await chmod(path.join(b, P + "denied", "inner"), 0o000); await utimes(path.join(b, P + "denied"), old, old);
  await mkdir(path.join(b, "sub", P + "nested"), { recursive: true }); await utimes(path.join(b, "sub", P + "nested"), old, old);
  t.after(() => chmod(path.join(b, P + "denied", "inner"), 0o700).catch(() => {}));
  const r = await cli(["--source", src], { ...SQLITE_ENV, VET_DATA_DIR: dataDir });
  log("fs-edges", r.code, JSON.stringify(r.out));
  log("fs-edges remaining", JSON.stringify(await names(dataDir)), "outside kept:", JSON.stringify(await readdir(outside)));
  assert.ok(!r.out.includes(dataDir) && !r.out.includes("denied") && !r.out.includes("young"));
});

test("unreadable backups directory: dry run and import (sqlite)", async (t) => {
  const src = await source(t), dataDir = await tmp(t, "p293-data-");
  const b = path.join(dataDir, "backups"); await mkdir(b, { recursive: true });
  await chmod(b, 0o300); t.after(() => chmod(b, 0o700).catch(() => {}));
  const dry = await cli(["--source", src, "--dry-run"], { ...SQLITE_ENV, VET_DATA_DIR: dataDir });
  log("unreadable-backups dry", dry.code, JSON.stringify(dry.out));
  const real = await cli(["--source", src], { ...SQLITE_ENV, VET_DATA_DIR: dataDir });
  log("unreadable-backups import", real.code, JSON.stringify(real.out));
});
