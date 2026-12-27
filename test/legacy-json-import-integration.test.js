// #209 DEP-04 integration: the explicit legacy JSON import against real authorities (SQLite on disk always; a
// throwaway PostgreSQL 16 database when VET_PG_TEST_URL is set). Sources are copies of test/fixtures/legacy-json.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { migrateLegacyJson } from "../scripts/migrate-legacy-json.js";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "legacy-json");
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const storePaths = (dir) => ({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });
const open = (dir, options = {}) => createStore({ ...storePaths(dir), ...options });

async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function legacySource(t) {
  const directory = await tempDir(t, "vet-209-source-");
  await cp(FIXTURE, directory, { recursive: true });
  await rm(path.join(directory, "README.md"));
  return directory;
}
async function fingerprint(directory) {
  const out = {};
  for (const name of ["patients.json", "visits.json", ".clinic-id", "backups/changes.jsonl"]) {
    const file = path.join(directory, name);
    if (existsSync(file)) out[name] = { sha: sha(await readFile(file)), mtimeMs: (await stat(file)).mtimeMs };
  }
  return out;
}
const retainedDirs = async (dataDir) => (await readdir(path.join(dataDir, "backups")).catch(() => [])).filter((name) => name.startsWith("legacy-import-"));
const ledger = (dataDir) => {
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"), { readOnly: true });
  try { return JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'migration_provenance'").get().value); } finally { db.close(); }
};
async function snapshotOf(dataDir) {
  const store = open(dataDir);
  try {
    return {
      state: await store.readState(),
      binding: (await store.getClinicBinding()).authorityClinicId,
      migrations: (await store.listAuditEvents({ action: "storage.migrate" })).map((event) => event.metadata),
    };
  } finally { await store.close(); }
}
const SQLITE_ENV = { VET_STORAGE: "sqlite" };

test("#209 integration AC1 (reported defect): opening a store on a directory holding legacy files and a marker reads none of them", async (t) => {
  const dataDir = await legacySource(t);
  const before = await fingerprint(dataDir);
  const store = open(dataDir);
  await store.checkReady();
  assert.deepEqual(await store.listPatients(), [], "startup does not import patients.json");
  assert.deepEqual(await store.listVisits(), [], "startup does not import visits.json");
  assert.equal((await store.getClinicBinding()).authorityClinicId, null, "startup does not bind the clinic from .clinic-id");
  await store.bindClinic("north"); // the database binding still works and is not checked against the marker
  assert.equal((await store.getClinicBinding()).authorityClinicId, "north");
  await store.close();
  assert.deepEqual(await fingerprint(dataDir), before, "legacy files are untouched");
  assert.equal(existsSync(path.join(dataDir, ".clinic-id.migrated")), false, "the marker is not renamed");
  assert.deepEqual(await retainedDirs(dataDir), [], "no retained import copy");
});

test("#209 integration AC1/AC2: the import persists records, binds the clinic, retains the sources once and keeps one ledger and event", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-209-data-");
  // The operator started the server first: the empty database it created still accepts the import.
  const first = open(dataDir);
  await first.checkReady();
  await first.close();

  const report = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(report.outcome, "imported");
  assert.deepEqual([report.patientCount, report.visitCount, report.changeCount], [2, 1, 1]);
  const after = await snapshotOf(dataDir);
  assert.deepEqual(after.state.patients.map(({ id, name }) => [id, name]), [["p-0001", "Synthetic Biscuit"], ["p-0002", "Synthetic Pepper"]]);
  assert.deepEqual(after.state.visits.map(({ id, patientId }) => [id, patientId]), [["v-0001", "p-0001"]]);
  assert.equal(after.binding, "synthetic-clinic", "the source marker binds the unbound database");
  assert.deepEqual(after.migrations.filter(({ patientCount }) => patientCount > 0), [{ patientCount: 2, visitCount: 1, changeCount: 1, source: "migration" }]);

  const retained = await retainedDirs(dataDir);
  assert.equal(retained.length, 1);
  const recorded = ledger(dataDir);
  assert.equal(recorded.retained, retained[0]);
  assert.deepEqual(recorded.sources.map(({ name }) => name).sort(), ["changes.jsonl", "patients.json", "visits.json"]);
  for (const entry of recorded.sources) {
    const copy = await readFile(path.join(dataDir, "backups", retained[0], entry.name));
    assert.equal(sha(copy), entry.sha256, `${entry.name}: retained bytes match the ledger`);
    assert.equal(sha(await readFile(path.join(source, entry.name === "changes.jsonl" ? "backups/changes.jsonl" : entry.name))), entry.sha256);
  }
  const store = open(dataDir);
  const changes = await store.listChanges();
  assert.ok(changes.some(({ id }) => id === "legacy-change-0001"), "legacy change history stays reviewable");
  // A normal write after the import, then a rerun: nothing more is imported or retained.
  await store.upsertPatient({ name: "Synthetic Later", species: "cat" });
  await store.close();
  const rerun = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(rerun.outcome, "already_imported");
  assert.deepEqual(await retainedDirs(dataDir), retained, "retained once");
  const restarted = await snapshotOf(dataDir);
  assert.equal(restarted.state.patients.length, 3);
  assert.equal(restarted.migrations.length, after.migrations.length, "no second storage.migrate event");
});

test("#209 integration AC1: refusals write nothing (different source, nonempty target, clinic mismatch, invalid source)", async (t) => {
  const cases = [
    ["ALREADY_IMPORTED_DIFFERENT", async (source, dataDir) => {
      await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
      await writeFile(path.join(source, "patients.json"), JSON.stringify([{ id: "p-0009", name: "Synthetic Other", species: "cat" }]));
    }],
    ["TARGET_NOT_EMPTY", async (_source, dataDir) => {
      const store = open(dataDir);
      await store.upsertPatient({ name: "Synthetic Existing", species: "dog" });
      await store.close();
    }],
    ["CLINIC_MISMATCH", async (_source, dataDir) => {
      const store = open(dataDir);
      await store.bindClinic("north");
      await store.close();
    }],
    ["CLINIC_MISMATCH", async () => {}, { clinicId: "south" }],
    ["LEGACY_INVALID", async (source) => { await writeFile(path.join(source, "visits.json"), "[null]"); }],
    ["NO_SOURCE", async (source) => { await rm(path.join(source, "patients.json")); await rm(path.join(source, "visits.json")); }],
  ];
  for (const [code, arrange, options = {}] of cases) {
    await t.test(code, async (t) => {
      const source = await legacySource(t);
      const dataDir = await tempDir(t, "vet-209-data-");
      await arrange(source, dataDir);
      const before = existsSync(path.join(dataDir, "vetscribe.sqlite")) ? await snapshotOf(dataDir) : null;
      const retained = await retainedDirs(dataDir);
      await assert.rejects(migrateLegacyJson({ source, dataDir, ...options }, { env: SQLITE_ENV }), (error) => {
        assert.equal(error.code, code);
        assert.ok(!error.message.includes(source) && !error.message.includes(dataDir) && !error.message.includes("Synthetic"), "value-free");
        return true;
      });
      if (before) assert.deepEqual(await snapshotOf(dataDir), before, "authority unchanged");
      assert.deepEqual(await retainedDirs(dataDir), retained, "no new retained copy");
    });
  }
});

test("#209 integration AC1: a commit failure removes this run's retained copy and imports nothing; the retry succeeds", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-209-data-");
  const fail = { beforeCommit: () => { throw Object.assign(new Error("synthetic commit failure"), { code: "SYNTHETIC" }); } };
  await assert.rejects(migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV, storeOptions: { hooks: fail } }), { code: "SYNTHETIC" });
  const failed = await snapshotOf(dataDir);
  assert.deepEqual(failed.state, { patients: [], visits: [] });
  assert.equal(failed.binding, null);
  assert.deepEqual(failed.migrations.filter(({ patientCount }) => patientCount > 0), [], "no success audit event");
  assert.deepEqual(await retainedDirs(dataDir), [], "the partial retained copy is removed");
  const retry = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV });
  assert.equal(retry.outcome, "imported");
  assert.equal((await retainedDirs(dataDir)).length, 1);
  assert.equal((await snapshotOf(dataDir)).state.patients.length, 2);
});

test("#209 integration AC1 (review): a failure after COMMIT keeps the committed retained copy the ledger names", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-209-data-");
  const late = { afterCommit: () => { throw Object.assign(new Error("synthetic post-commit failure"), { code: "SYNTHETIC" }); } };
  await assert.rejects(migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV, storeOptions: { hooks: late } }), { code: "SYNTHETIC" });
  const retained = await retainedDirs(dataDir);
  assert.equal(retained.length, 1, "the committed copy is kept");
  assert.equal(ledger(dataDir).retained, retained[0]);
  assert.equal((await snapshotOf(dataDir)).state.patients.length, 2);
  assert.equal((await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV })).outcome, "already_imported");
});

test("#209 integration AC1 (review): concurrent attempts in the same millisecond retain into separate directories", async (t) => {
  const { readLegacySource, retainLegacySources } = await import("../lib/storage/legacyImport.js");
  const source = await readLegacySource(await legacySource(t));
  const backupDir = path.join(await tempDir(t, "vet-209-data-"), "backups");
  const stamp = "2026-12-26T00-00-00.000Z";
  const [a, b] = await Promise.all([retainLegacySources(source.files, backupDir, stamp), retainLegacySources(source.files, backupDir, stamp)]);
  assert.notEqual(a, b);
  for (const directory of [a, b]) assert.match(path.basename(directory), /^legacy-import-[0-9TZ.-]+$/, "#21 discovery still finds it");
  // A failed copy removes only this attempt's own directory.
  const broken = [...source.files, Object.defineProperty({ name: "visits.json", file: "x", sha256: "0", size: 0 }, "bytes", { value: Buffer.from("x") })];
  await assert.rejects(retainLegacySources(broken, backupDir, stamp));
  assert.deepEqual((await readdir(backupDir)).sort(), [path.basename(a), path.basename(b)].sort());
});

test("#209 integration AC1 (provenance edge case): a source edited during the import leaves ledger and retained copy consistent", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-209-data-");
  const edit = { beforeCommit: async () => { await writeFile(path.join(source, "patients.json"), "  []"); } };
  const report = await migrateLegacyJson({ source, dataDir }, { env: SQLITE_ENV, storeOptions: { hooks: edit } });
  assert.equal(report.outcome, "imported");
  const [retained] = await retainedDirs(dataDir);
  for (const entry of ledger(dataDir).sources) {
    const copy = await readFile(path.join(dataDir, "backups", retained, entry.name));
    assert.equal(copy.length, entry.size);
    assert.equal(sha(copy), entry.sha256, `${entry.name}: the retained copy is the validated bytes`);
  }
  assert.equal((await snapshotOf(dataDir)).state.patients.length, 2, "the committed records are the validated input");
});

test("#209 integration AC1: --dry-run validates and decides without writing", async (t) => {
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-209-data-");
  const report = await migrateLegacyJson({ source, dataDir, dryRun: true }, { env: SQLITE_ENV });
  assert.equal(report.outcome, "would_import");
  assert.deepEqual([report.patientCount, report.visitCount], [2, 1]);
  assert.deepEqual(await readdir(dataDir), [], "a fresh SQLite target is not created by a dry run");
  await assert.rejects(migrateLegacyJson({ source, dataDir, dryRun: true, clinicId: "south" }, { env: SQLITE_ENV }), { code: "CLINIC_MISMATCH" });
  assert.deepEqual(await readdir(dataDir), []);
  const after = await snapshotOf(dataDir);
  assert.deepEqual(after.state, { patients: [], visits: [] });
  assert.deepEqual(await retainedDirs(dataDir), []);
});

const url = process.env.VET_PG_TEST_URL;
test("#209 integration AC1 (PostgreSQL): the import writes the configured authority, never a SQLite file", { skip: !url && "set VET_PG_TEST_URL to run against PostgreSQL 16" }, async (t) => {
  const { throwawayPostgres } = await import("./helpers/exportFixtures.js");
  const pg = await throwawayPostgres(t);
  const source = await legacySource(t);
  const dataDir = await tempDir(t, "vet-209-pgdata-");
  const report = await migrateLegacyJson({ source, dataDir }, { env: pg.env });
  assert.equal(report.outcome, "imported");
  assert.equal(existsSync(path.join(dataDir, "vetscribe.sqlite")), false, "no SQLite authority created");
  assert.equal((await retainedDirs(dataDir)).length, 1, "retained copy beside the destination's backups");
  const store = pg.store(dataDir);
  try {
    assert.deepEqual((await store.listPatients()).map(({ id }) => id), ["p-0001", "p-0002"]);
    assert.equal((await store.getClinicBinding()).authorityClinicId, "synthetic-clinic");
    assert.equal((await store.listAuditEvents({ action: "storage.migrate" })).length, 1);
  } finally { await store.close(); }
  assert.equal((await migrateLegacyJson({ source, dataDir }, { env: pg.env })).outcome, "already_imported");
  await assert.rejects(migrateLegacyJson({ source, dataDir, clinicId: "south" }, { env: pg.env }), { code: "CLINIC_MISMATCH" });
});
