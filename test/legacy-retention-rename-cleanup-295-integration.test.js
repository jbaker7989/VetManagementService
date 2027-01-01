// #295 integration: the real import path (scripts/migrate-legacy-json.js migrateLegacyJson, store.importLegacyJson,
// a SQLite authority on disk) with a real temporary backup directory whose fsync after the rename fails with an
// injected EIO. Nothing commits, no legacy-import-* directory is left for #21 history discovery, and a retry succeeds
// with exactly one retained directory, the one the ledger names. PostgreSQL is not exercised: the fault and the fix are
// in the filesystem retention that runs before either authority's commit (see clarify.md). Synthetic fixture only.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { discoverRetainedHistorySources } from "../lib/storage/legacyImport.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";
import { failDirectorySync } from "./helpers/failDirectorySync.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "fixtures", "legacy-json");
const ENV = { VET_STORAGE: "sqlite", VET_EVAL_API_KEY: "" };

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function legacySource(t) {
  const directory = await tempDir(t, "vet-295-source-");
  await cp(FIXTURE, directory, { recursive: true });
  await rm(path.join(directory, "README.md"));
  return directory;
}
const retainedNames = async (dataDir) => (await readdir(path.join(dataDir, "backups")).catch(() => [])).filter((name) => name.includes("legacy-import-"));
const retainedLogs = async (dataDir) => (await discoverRetainedHistorySources(path.join(dataDir, "backups"))).filter(({ kind }) => kind === "retained_change_log");
const ledger = (dataDir) => {
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"), { readOnly: true });
  try { return JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get()?.value ?? "null"); } finally { db.close(); }
};
async function committed(dataDir) {
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
  try {
    return {
      patients: (await store.listPatients()).length, visits: (await store.listVisits()).length,
      successes: (await store.listAuditEvents({ action: "storage.migrate" })).filter(({ outcome, metadata }) => outcome === "success" && metadata.patientCount > 0).length,
    };
  } finally { await store.close(); }
}

test("#295 integration AC1: an EIO on the backup directory sync after the rename commits nothing and leaves nothing to discover; a retry retains exactly one", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-295-data-");
  const env = { ...ENV, VET_DATA_DIR: dataDir };

  // Two failing attempts on the same host: neither may leave a directory behind.
  for (const attempt of [1, 2]) {
    const restore = failDirectorySync("backup", { times: 1 });
    try {
      await assert.rejects(migrateLegacyJson({ source, dataDir, clinicId: "synthetic-clinic" }, { env }), { code: "EIO" }, `attempt ${attempt} fails with the original error`);
    } finally { restore(); }
    assert.equal(restore.state.failures, 1, `attempt ${attempt}: the injected fault fired once`);
    assert.deepEqual(await retainedNames(dataDir), [], `attempt ${attempt}: no legacy-import-* or staging directory is left`);
    assert.deepEqual(await retainedLogs(dataDir), [], `attempt ${attempt}: history discovery finds no retained source`);
  }
  assert.equal(ledger(dataDir)?.retained ?? null, null, "the ledger names no retained directory (a fresh database records an empty one)");
  assert.equal(ledger(dataDir)?.patientCount ?? 0, 0, "the ledger records no imported records");
  assert.deepEqual(await committed(dataDir), { patients: 0, visits: 0, successes: 0 }, "no records and no success audit event");

  // The retry without the fault imports and retains exactly one directory, the one the ledger names.
  assert.equal((await migrateLegacyJson({ source, dataDir, clinicId: "synthetic-clinic" }, { env })).outcome, "imported");
  const { retained } = ledger(dataDir);
  assert.deepEqual(await retainedNames(dataDir), [retained]);
  assert.deepEqual((await retainedLogs(dataDir)).map(({ label }) => label), [`backups/${retained}/changes.jsonl`]);
  assert.deepEqual(await committed(dataDir), { patients: 2, visits: 1, successes: 1 });
});

test("#295 integration: an EIO on the staging directory sync (before the rename) still commits nothing and leaves nothing", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-295-data-");
  const env = { ...ENV, VET_DATA_DIR: dataDir };
  const restore = failDirectorySync("staging");
  try {
    await assert.rejects(migrateLegacyJson({ source, dataDir, clinicId: "synthetic-clinic" }, { env }), { code: "EIO" });
  } finally { restore(); }
  assert.deepEqual(await retainedNames(dataDir), []);
  assert.equal(ledger(dataDir)?.retained ?? null, null);
  assert.deepEqual(await committed(dataDir), { patients: 0, visits: 0, successes: 0 });
});
