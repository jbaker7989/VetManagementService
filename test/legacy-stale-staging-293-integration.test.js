// #293 integration (AC2): orphan `.legacy-import-staging-*` directories in a real temporary backup directory, through
// the real import command function and authorities (SQLite on disk always; a throwaway PostgreSQL 16 database when
// VET_PG_TEST_URL is set). An import that holds the import lock removes only the orphan older than the set age; a dry
// run only reports; while another holder has the lock the import refuses and touches nothing. Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cp, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { createStore, AUTHORITY_FILE } from "../lib/store.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FIXTURE = path.join(HERE, "fixtures", "legacy-json");
const KILL = path.join(HERE, "helpers", "killDuringRetention.mjs");
const HOUR = 60 * 60 * 1000;
const SQLITE_ENV = { VET_STORAGE: "sqlite", VET_CLINIC_ID: "synthetic-clinic" };
const OLD = ".legacy-import-staging-2026-12-01T00-00-00.000Z-000000001";
const YOUNG = ".legacy-import-staging-2026-12-01T00-00-00.000Z-000000002";
const storePaths = (dir) => ({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function legacySource(t) {
  const directory = await tempDir(t, "vet-293-source-");
  await cp(FIXTURE, directory, { recursive: true, filter: (src) => path.basename(src) !== "README.md" });
  return directory;
}
async function age(target, ageMs) {
  const when = new Date(Date.now() - ageMs);
  await utimes(target, when, when);
}
// An orphan as a killed retention leaves it: a hidden staging directory holding a partial copy.
async function plantOrphans(dataDir) {
  const backups = path.join(dataDir, "backups");
  for (const [name, ageMs] of [[OLD, 2 * HOUR], [YOUNG, HOUR / 4]]) {
    await mkdir(path.join(backups, name), { recursive: true });
    await writeFile(path.join(backups, name, "patients.json"), "[]");
    await age(path.join(backups, name), ageMs);
  }
}
const backupNames = async (dataDir) => (await readdir(path.join(dataDir, "backups")).catch(() => [])).sort();
const staging = (names) => names.filter((name) => name.startsWith(".legacy-import-staging-"));
const retained = (names) => names.filter((name) => name.startsWith("legacy-import-"));

test("#293 integration AC1/AC2: an import holding the lock removes only the orphan older than the set age (SQLite)", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-293-data-");
  await plantOrphans(dataDir);
  const result = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(result.outcome, "imported");
  assert.deepEqual(result.staleStaging, { found: 1, removed: 1, minAgeMs: HOUR });
  const names = await backupNames(dataDir);
  assert.deepEqual(staging(names), [YOUNG], "the young orphan is left alone");
  assert.equal(retained(names).length, 1, "this run's copies were retained and renamed into place");
  // The young one is never counted; a rerun reports nothing stale.
  const again = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(again.outcome, "already_imported");
  assert.equal(again.staleStaging, undefined);
  assert.deepEqual(staging(await backupNames(dataDir)), [YOUNG]);
});

test("#293 integration AC1/AC2: a dry run reports the old orphan and removes nothing (with and without a database)", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-293-data-");
  await plantOrphans(dataDir);
  const before = await backupNames(dataDir);
  const fresh = await migrateLegacyJson({ source, dataDir, dryRun: true }, { env: SQLITE_ENV });
  assert.equal(fresh.outcome, "would_import");
  assert.deepEqual(fresh.staleStaging, { found: 1, removed: 0, minAgeMs: HOUR });
  assert.equal(existsSync(path.join(dataDir, AUTHORITY_FILE)), false, "a dry run still creates no database");
  const store = createStore(storePaths(dataDir));
  try { await store.checkReady(); } finally { await store.close(); }
  const existing = await migrateLegacyJson({ source, dataDir, dryRun: true }, { env: SQLITE_ENV });
  assert.equal(existing.outcome, "would_import");
  assert.deepEqual(existing.staleStaging, { found: 1, removed: 0, minAgeMs: HOUR });
  assert.deepEqual(await backupNames(dataDir), before, "nothing removed");
});

// Another import holds the authority's import lock: this run refuses before it retains or removes anything; once the
// lock is released, the same command removes the old orphan and imports.
async function heldLockRefuses(t, env, openStore) {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-293-data-");
  await plantOrphans(dataDir);
  const before = await backupNames(dataDir);
  const holder = openStore(dataDir);
  try {
    await holder.checkReady();
    const lock = await holder.authority.acquireLock("legacy-json-import");
    assert.ok(lock, "the simulated concurrent import holds the lock");
    try {
      // A short wait keeps the test quick; the command waits up to IMPORT_LOCK_WAIT_MS before it refuses.
      const started = Date.now();
      await assert.rejects(migrateLegacyJson({ source, dataDir }, { env, lockWaitMs: 300 }), { name: "LegacyImportRefusal", code: "IMPORT_IN_PROGRESS" });
      assert.ok(Date.now() - started >= 300, "it waited for the lock before it refused");
      assert.deepEqual(await backupNames(dataDir), before, "no orphan removed and nothing retained while the lock is held");
      assert.equal((await holder.listPatients()).length, 0, "nothing imported");
    } finally { await lock.release(); }
  } finally { await holder.close(); }
  const result = await migrateLegacyJson({ source, dataDir }, { env });
  assert.equal(result.outcome, "imported");
  assert.deepEqual(result.staleStaging, { found: 1, removed: 1, minAgeMs: HOUR });
  assert.deepEqual(staging(await backupNames(dataDir)), [YOUNG]);
}

test("#293 integration AC1/AC2: while another import holds the lock, the import refuses and leaves every orphan (SQLite)", async (t) => {
  await heldLockRefuses(t, SQLITE_ENV, (dir) => createStore(storePaths(dir)));
});

test("#293 integration AC1: a run that finds the lock held waits, then proceeds once the holder releases it (SQLite)", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-293-data-");
  await plantOrphans(dataDir);
  const holder = createStore(storePaths(dataDir));
  try {
    await holder.checkReady();
    const lock = await holder.authority.acquireLock("legacy-json-import");
    assert.ok(lock);
    const waiting = migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV, lockWaitMs: 10000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(staging(await backupNames(dataDir)), [OLD, YOUNG], "nothing removed while the lock is held");
    await lock.release();
    const result = await waiting;
    assert.equal(result.outcome, "imported");
    assert.deepEqual(result.staleStaging, { found: 1, removed: 1, minAgeMs: HOUR });
  } finally { await holder.close(); }
  assert.deepEqual(staging(await backupNames(dataDir)), [YOUNG]);
});

const url = process.env.VET_PG_TEST_URL;
test("#293 integration AC1/AC2 (PostgreSQL): while another import holds the advisory lock, the import refuses and leaves every orphan", { skip: !url && "set VET_PG_TEST_URL to run against PostgreSQL 16" }, async (t) => {
  const { throwawayPostgres } = await import("./helpers/exportFixtures.js");
  const pg = await throwawayPostgres(t);
  await heldLockRefuses(t, pg.env, (dir) => pg.store(dir)); // the source marker names the clinic
});

test("#293 integration AC1/AC2 (proven defect): the orphan a SIGKILLed import leaves is removed by a later run once it is old", { timeout: 60000 }, async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-293-data-");
  const child = spawnSync(process.execPath, ["--import", KILL, path.join(ROOT, "scripts", "migrate-legacy-json.js"), "--source", source], {
    env: { PATH: process.env.PATH, VET_EVAL_API_KEY: "", ...SQLITE_ENV, VET_DATA_DIR: dataDir, VET_TEST_KILL_RETAINING: "changes.jsonl" },
    encoding: "utf8", timeout: 30000,
  });
  assert.equal(child.signal, "SIGKILL", `the import was killed mid-retention: ${child.stderr}`);
  const [orphan] = staging(await backupNames(dataDir));
  assert.ok(orphan, "the killed import left a staging directory");
  // Right after the kill, the killed import's SQLite lease is still live: a rerun that cannot wait refuses and
  // touches nothing.
  await assert.rejects(migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV, lockWaitMs: 0 }), { code: "IMPORT_IN_PROGRESS" });
  assert.deepEqual(staging(await backupNames(dataDir)), [orphan]);
  // A normal rerun waits for the lease to lapse (within the lock's 5 s TTL). The orphan is still younger than the set
  // age, so the rerun imports and leaves it.
  const rerun = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(rerun.outcome, "imported");
  assert.equal(rerun.staleStaging, undefined);
  assert.deepEqual(staging(await backupNames(dataDir)), [orphan]);
  // An hour later, the next run removes it.
  await age(path.join(dataDir, "backups", orphan), HOUR + 1000);
  const later = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(later.outcome, "already_imported");
  assert.deepEqual(later.staleStaging, { found: 1, removed: 1, minAgeMs: HOUR });
  const names = await backupNames(dataDir);
  assert.deepEqual(staging(names), [], "no staging directory is left");
  assert.equal(retained(names).length, 1, "the rerun's retained copies are kept");
});
