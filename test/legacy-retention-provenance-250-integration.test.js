// #250 integration: retention against the real import path and authorities (SQLite on disk always; a throwaway
// PostgreSQL 16 database when VET_PG_TEST_URL is set). A source replaced between the read and the retention, a
// retention that fails before the commit, and a retention killed mid-copy each leave the committed ledger and the
// retained copies describing the same validated bytes. Sources are copies of test/fixtures/legacy-json.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { discoverRetainedHistorySources, readLegacySource } from "../lib/storage/legacyImport.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "fixtures", "legacy-json");
const KILL = path.join(HERE, "helpers", "killDuringRetention.mjs");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const storePaths = (dir) => ({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
const SQLITE_ENV = { VET_STORAGE: "sqlite" };

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => { await chmod(directory, 0o700).catch(() => {}); await rm(directory, { recursive: true, force: true }); });
  return directory;
}
// The fixture plus an older rotated change log, so a cut-short retention can leave a discoverable change log.
async function legacySource(t) {
  const directory = await tempDir(t, "vet-250-source-");
  await cp(FIXTURE, directory, { recursive: true });
  await rm(path.join(directory, "README.md"));
  await writeFile(path.join(directory, "backups", "changes.1.jsonl"), `${JSON.stringify({ id: "c-250-older", type: "patient", recordId: "p-0001", at: "2026-01-01T00:00:00.000Z" })}\n`);
  return directory;
}
const backupNames = async (dataDir) => (await readdir(path.join(dataDir, "backups")).catch(() => [])).filter((name) => name.includes("legacy-import-"));
const sqliteLedger = (dataDir) => {
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"), { readOnly: true });
  try { return JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get()?.value ?? "null"); } finally { db.close(); }
};
async function committed(store) {
  try {
    return {
      patients: (await store.listPatients()).length, visits: (await store.listVisits()).length,
      binding: (await store.getClinicBinding()).authorityClinicId,
      successes: (await store.listAuditEvents({ action: "storage.migrate" })).filter(({ outcome, metadata }) => outcome === "success" && metadata.patientCount > 0).length,
    };
  } finally { await store.close(); }
}
// The ledger names one retained directory, the only `legacy-import-*` entry, and every source in it matches.
async function assertConsistent(dataDir, ledger) {
  const names = await backupNames(dataDir);
  assert.deepEqual(names, [ledger.retained], "the only retained directory is the one the ledger names");
  for (const entry of ledger.sources) {
    const copy = await readFile(path.join(dataDir, "backups", ledger.retained, entry.name));
    assert.equal(copy.length, entry.size, `${entry.name}: size matches the ledger`);
    assert.equal(sha(copy), entry.sha256, `${entry.name}: SHA-256 matches the ledger`);
  }
  const discovered = (await discoverRetainedHistorySources(path.join(dataDir, "backups"))).filter(({ kind }) => kind === "retained_change_log");
  assert.deepEqual(discovered.map(({ label }) => label), ["changes.1.jsonl", "changes.jsonl"].map((name) => `backups/${ledger.retained}/${name}`));
}

test("#250 integration AC1/AC3: a source replaced between the read and the retention is retained as the validated bytes", async (t) => {
  const sourceDir = await legacySource(t);
  const dataDir = await tempDir(t, "vet-250-data-");
  const legacy = await readLegacySource(sourceDir);
  // The barrier: the read has validated and hashed every file; now each is replaced before the import retains it.
  await writeFile(path.join(sourceDir, "patients.json"), "  []");
  await writeFile(path.join(sourceDir, "backups", "changes.jsonl"), "\n");
  const store = createStore(storePaths(dataDir));
  try { assert.equal((await store.importLegacyJson(legacy, { clinicId: "synthetic-clinic" })).outcome, "imported"); } finally { await store.close(); }
  const ledger = sqliteLedger(dataDir);
  assert.deepEqual(ledger.sources, legacy.files.map(({ name, sha256, size }) => ({ name, sha256, size })));
  await assertConsistent(dataDir, ledger);
  assert.deepEqual(await committed(createStore(storePaths(dataDir))), { patients: 2, visits: 1, binding: "synthetic-clinic", successes: 1 });
});

// Retention fails inside store.importLegacyJson, after the store is open and ready: first it cannot create its directory
// (a read-only backup directory), then a copy fails part way (the second read-back). Each time nothing is committed and
// no directory is left; the retry through the normal command retains again from the same validated bytes.
async function failedRetentionThenRetry(t, env, openStore) {
  const sourceDir = await legacySource(t);
  const dataDir = await tempDir(t, "vet-250-data-");
  const legacy = await readLegacySource(sourceDir);
  const backups = path.join(dataDir, "backups");
  const store = openStore(dataDir);
  try {
    await store.checkReady();
    await mkdir(backups, { recursive: true });
    await chmod(backups, 0o500);
    await assert.rejects(store.importLegacyJson(legacy, { clinicId: "synthetic-clinic" }), { code: "EACCES", syscall: "mkdir" });
    await chmod(backups, 0o700);
    const { readFile: realRead } = fsp;
    let reads = 0;
    fsp.readFile = async function (target, ...rest) {
      if (/legacy-import-/.test(String(target)) && ++reads === 2) throw Object.assign(new Error("synthetic read-back failure"), { code: "EIO" });
      return realRead.call(this, target, ...rest);
    };
    try { await assert.rejects(store.importLegacyJson(legacy, { clinicId: "synthetic-clinic" }), { code: "EIO" }); } finally { fsp.readFile = realRead; }
    assert.equal(reads, 2, "the second copy's read-back failed");
  } finally { await chmod(backups, 0o700).catch(() => {}); await store.close(); }
  assert.deepEqual(await backupNames(dataDir), [], "no retained or staged directory");
  assert.deepEqual(await committed(openStore(dataDir)), { patients: 0, visits: 0, binding: null, successes: 0 }, "nothing committed");
  assert.equal((await migrateLegacyJson({ source: sourceDir, dataDir }, { env })).outcome, "imported");
  assert.deepEqual(await committed(openStore(dataDir)), { patients: 2, visits: 1, binding: "synthetic-clinic", successes: 1 });
  return dataDir;
}

test("#250 integration AC1/AC2: a failed retention commits no records, binding or success audit event (SQLite); the retry succeeds", { skip: process.getuid?.() === 0 && "root ignores directory permissions" }, async (t) => {
  const dataDir = await failedRetentionThenRetry(t, SQLITE_ENV, (dir) => createStore(storePaths(dir)));
  await assertConsistent(dataDir, sqliteLedger(dataDir));
});

const url = process.env.VET_PG_TEST_URL;
test("#250 integration AC1/AC2 (PostgreSQL): a failed retention commits nothing; the retry succeeds", { skip: (!url && "set VET_PG_TEST_URL to run against PostgreSQL 16") || (process.getuid?.() === 0 && "root ignores directory permissions") }, async (t) => {
  const { throwawayPostgres } = await import("./helpers/exportFixtures.js");
  const pg = await throwawayPostgres(t);
  const dataDir = await failedRetentionThenRetry(t, pg.env, (dir) => pg.store(dir));
  const store = pg.store(dataDir);
  let ledger;
  try { ledger = await store.readLegacyHistoryState(); } finally { await store.close(); }
  const names = await backupNames(dataDir);
  assert.equal(names.length, 1, "one retained directory");
  for (const entry of ledger.cutoverSources) assert.equal(sha(await readFile(path.join(dataDir, "backups", names[0], entry.name))), entry.sha256);
});

test("#250 integration AC1/AC2 (proven defect): a retention killed mid-copy leaves nothing discoverable; the retry's ledger matches its only copy", async (t) => {
  const sourceDir = await legacySource(t);
  const dataDir = await tempDir(t, "vet-250-data-");
  const script = `import { readLegacySource, retainLegacySources } from ${JSON.stringify(new URL("../lib/storage/legacyImport.js", import.meta.url).href)};
    const legacy = await readLegacySource(process.argv[1]);
    await retainLegacySources(legacy.files, process.argv[2], "2026-12-27T00-00-00.000Z");`;
  const child = spawnSync(process.execPath, ["--import", KILL, "--input-type=module", "-e", script, sourceDir, path.join(dataDir, "backups")], {
    env: { PATH: process.env.PATH, VET_TEST_KILL_RETAINING: "changes.jsonl" }, encoding: "utf8", timeout: 30000,
  });
  assert.equal(child.signal, "SIGKILL", `the retention was cut short: ${child.stderr}`);
  assert.deepEqual((await backupNames(dataDir)).filter((name) => name.startsWith("legacy-import-")), [], "no partial legacy-import-* directory");
  assert.deepEqual(await discoverRetainedHistorySources(path.join(dataDir, "backups")), [], "#21 discovery finds no partial cutover copy");
  // The operator reruns the import: it retains again from freshly validated bytes and commits once.
  assert.equal((await migrateLegacyJson({ source: sourceDir, dataDir }, { env: SQLITE_ENV })).outcome, "imported");
  const ledger = sqliteLedger(dataDir);
  const visible = (await backupNames(dataDir)).filter((name) => name.startsWith("legacy-import-"));
  assert.deepEqual(visible, [ledger.retained]);
  for (const entry of ledger.sources) assert.equal(sha(await readFile(path.join(dataDir, "backups", ledger.retained, entry.name))), entry.sha256);
  const discovered = (await discoverRetainedHistorySources(path.join(dataDir, "backups"))).map(({ label }) => label);
  assert.deepEqual(discovered.filter((label) => label.includes("legacy-import-")), ["changes.1.jsonl", "changes.jsonl"].map((name) => `backups/${ledger.retained}/${name}`));
});
