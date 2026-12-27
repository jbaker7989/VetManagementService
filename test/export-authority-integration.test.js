// #238 INTEGRATION: exportCollections against real authorities. SQLite always; PostgreSQL 16 when VET_PG_TEST_URL is
// set (a throwaway database per test, migrated into the configured "vetscribe" schema, then dropped). Each PostgreSQL
// case also holds a conflicting historical SQLite clinic in the data directory. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { exportCollections } from "../scripts/export.js";
import { createStore } from "../lib/store.js";
import { PG_PATIENT, SQLITE_PATIENT, exportNames, seed, seedSqlite, sqliteFingerprint, storePaths, tempDir } from "./helpers/exportFixtures.js";

const exported = async (store) => {
  try { return (await store.listAuditEvents({ action: "data.exported" })).map((event) => ({ outcome: event.outcome, clinicId: event.clinicId, metadata: event.metadata })); }
  finally { await store.close(); }
};
const success = (clinicId = null) => ({ outcome: "success", clinicId, metadata: { patientCount: 1, visitCount: 1, format: "json" } });
const rootSkip = process.getuid?.() === 0 && "root ignores directory permissions";

// --- SQLite (AC3): explicit, default and production-explicit export are unchanged ---

for (const [label, env] of [["default (VET_STORAGE unset)", {}], ["explicit VET_STORAGE=sqlite", { VET_STORAGE: "sqlite" }],
  ["production with explicit VET_STORAGE=sqlite and matching clinic", { VET_STORAGE: "sqlite", VET_MODE: "production", VET_CLINIC_ID: "north" }]]) {
  test(`#238 integration (SQLite, AC3): ${label} exports the SQLite clinic with 0700/0600 files and audits there`, async (t) => {
    const dataDir = await tempDir(t);
    const state = await seedSqlite(dataDir, { name: SQLITE_PATIENT, clinicId: "north" });
    const out = path.join(dataDir, "out");
    assert.deepEqual(await exportCollections({ dataDir, out }, { env }), { patientCount: 1, visitCount: 1 });
    assert.deepEqual(exportNames(out), [SQLITE_PATIENT]);
    assert.equal((await stat(out)).mode & 0o777, 0o700);
    for (const name of ["patients.json", "visits.json"]) assert.equal((await stat(path.join(out, name))).mode & 0o777, 0o600, name);
    assert.deepEqual((await readdir(out)).sort(), ["patients.json", "visits.json"], "no temporary files remain");
    const store = createStore(storePaths(dataDir));
    assert.deepEqual(await store.readState(), state);
    assert.deepEqual(await exported(store), [success("north")]);
  });
}

test("#238 integration (SQLite, AC2): a mismatched VET_CLINIC_ID refuses with no files and no audit event", async (t) => {
  const dataDir = await tempDir(t);
  await seedSqlite(dataDir, { name: SQLITE_PATIENT, clinicId: "north" });
  const out = path.join(dataDir, "out");
  await assert.rejects(exportCollections({ dataDir, out }, { env: { VET_STORAGE: "sqlite", VET_CLINIC_ID: "south" } }), { code: "CLINIC_BINDING_MISMATCH" });
  assert.equal(existsSync(out), false);
  assert.deepEqual(await exported(createStore(storePaths(dataDir))), []);
});

test("#238 integration (SQLite, AC3): production with VET_STORAGE unset refuses before opening the SQLite file", async (t) => {
  const dataDir = await tempDir(t);
  await seedSqlite(dataDir, { name: SQLITE_PATIENT, clinicId: "north" });
  const before = sqliteFingerprint(dataDir);
  const out = path.join(dataDir, "out");
  await assert.rejects(exportCollections({ dataDir, out }, { env: { VET_MODE: "production", VET_CLINIC_ID: "north" } }), /VET_STORAGE/);
  assert.equal(existsSync(out), false);
  assert.deepEqual(sqliteFingerprint(dataDir), before);
});

// --- PostgreSQL (AC1, AC2) ---

const url = process.env.VET_PG_TEST_URL;
if (url) {
  const { throwawayPostgres } = await import("./helpers/exportFixtures.js");

  async function conflicting(t, options) {
    const pg = await throwawayPostgres(t, options);
    const dataDir = await tempDir(t, "vet-238-data-");
    await seedSqlite(dataDir, { name: SQLITE_PATIENT });
    return { pg, dataDir, out: path.join(dataDir, "out"), before: sqliteFingerprint(dataDir), pgDir: await tempDir(t, "vet-238-pgdir-") };
  }
  const noSecrets = (pg, text) => {
    for (const value of [pg.password, pg.url, `${pg.host}:${pg.port}`, pg.database]) assert.ok(!text.includes(value), "no connection details");
  };

  test("#238 integration (PostgreSQL, AC1): export reads PostgreSQL, audits there, and leaves the historical SQLite file alone", async (t) => {
    const { pg, dataDir, out, before, pgDir } = await conflicting(t);
    const state = await seed(pg.store(pgDir), { name: PG_PATIENT });
    assert.deepEqual(await exportCollections({ dataDir, out }, { env: pg.env }), { patientCount: 1, visitCount: 1 });
    assert.deepEqual(exportNames(out), [PG_PATIENT]);
    assert.equal((await stat(out)).mode & 0o777, 0o700);
    for (const name of ["patients.json", "visits.json"]) assert.equal((await stat(path.join(out, name))).mode & 0o777, 0o600, name);
    const store = pg.store(pgDir);
    assert.deepEqual(await store.readState(), state, "export changed no PostgreSQL rows");
    const [event] = await store.listAuditEvents({ action: "data.exported" });
    noSecrets(pg, JSON.stringify(event));
    assert.deepEqual(await exported(store), [success()]);
    assert.deepEqual(sqliteFingerprint(dataDir), before, "the SQLite file is byte-for-byte unchanged");
    assert.deepEqual(await exported(createStore(storePaths(dataDir))), [], "no audit event in SQLite");
  });

  test("#238 integration (PostgreSQL, AC2): when the success audit cannot commit, no export files remain and nothing is audited", async (t) => {
    const { pg, dataDir, out, before, pgDir } = await conflicting(t);
    await seed(pg.store(pgDir), { name: PG_PATIENT });
    await pg.sql.query(`CREATE FUNCTION vetscribe.reject_export() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action = 'data.exported' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$`);
    await pg.sql.query("CREATE TRIGGER reject_export BEFORE INSERT ON vetscribe.audit_events FOR EACH ROW EXECUTE FUNCTION vetscribe.reject_export()");
    await assert.rejects(exportCollections({ dataDir, out }, { env: pg.env }));
    assert.equal(existsSync(out), false, "no unaudited clinical bytes remain");
    assert.deepEqual(await exported(pg.store(pgDir)), []);
    assert.deepEqual(sqliteFingerprint(dataDir), before);
  });

  test("#238 integration (PostgreSQL, AC2): an unwritable --out leaves no files and audits a closed-reason failure in PostgreSQL",
    { skip: rootSkip }, async (t) => {
    const { pg, dataDir, out, before, pgDir } = await conflicting(t);
    await seed(pg.store(pgDir), { name: PG_PATIENT });
    await mkdir(out, { mode: 0o500 });
    t.after(() => chmod(out, 0o700).catch(() => {}));
    await assert.rejects(exportCollections({ dataDir, out }, { env: pg.env }), { code: "EACCES" });
    assert.deepEqual(await readdir(out), []);
    assert.deepEqual(await exported(pg.store(pgDir)), [{ outcome: "failure", clinicId: null, metadata: { format: "json", reason: "permission_denied" } }]);
    assert.deepEqual(sqliteFingerprint(dataDir), before);
  });

  test("#238 integration (PostgreSQL, AC2): an unmigrated database refuses without DDL, files or credentials in the error", async (t) => {
    const { pg, dataDir, out, before } = await conflicting(t, { migrate: false });
    await assert.rejects(exportCollections({ dataDir, out }, { env: pg.env }), (error) => {
      noSecrets(pg, `${error.message} ${error.stack} ${JSON.stringify(error)}`);
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(existsSync(out), false);
    assert.deepEqual(sqliteFingerprint(dataDir), before);
    const { rows } = await pg.sql.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')");
    assert.equal(rows[0].n, 0, "export created no tables or schema");
  });

  // #209: the marker is ignored (only `npm run migrate:legacy-json` reads it); the database binding check refuses.
  test("#238 integration (PostgreSQL, AC2, V-8/#209): a leftover .clinic-id marker is ignored and never binds; no meta change", async (t) => {
    const { readFile, writeFile } = await import("node:fs/promises");
    const { pg, dataDir, out, pgDir } = await conflicting(t);
    await seed(pg.store(pgDir), { name: PG_PATIENT }); // unbound
    const meta = async () => (await pg.sql.query("SELECT key, value FROM vetscribe.meta ORDER BY key")).rows;
    const before = await meta();
    assert.equal(before.some((row) => row.key === "clinic_id"), false);
    const marker = path.join(dataDir, ".clinic-id");
    await writeFile(marker, "north\n");
    // No configured clinic (a configured one needs TLS to PostgreSQL), so the unbound clinic exports; the SQLite case
    // below covers the configured-clinic refusal.
    assert.deepEqual(await exportCollections({ dataDir, out }, { env: pg.env }), { patientCount: 1, visitCount: 1 });
    assert.deepEqual(await meta(), before, "no binding row and no meta change");
    assert.equal(await readFile(marker, "utf8"), "north\n");
    assert.equal(existsSync(`${marker}.migrated`), false);
  });

  // CI flake (PR #240): pool.end() resolves before each backend has gone, so the fixture's forced drop can kill a closing
  // client. Its late "terminating connection" error must not become an uncaught exception in the next test.
  test("#238 integration (PostgreSQL, fixture): a late connection error on an ended fixture pool's client is not uncaught", async (t) => {
    const pg = await throwawayPostgres(t);
    const pool = pg.pool();
    const client = await pool.connect();
    client.release(); // idle: pg-pool's idle listener is attached
    await pool.end();
    const late = Object.assign(new Error("terminating connection due to administrator command"), { code: "57P01" });
    assert.doesNotThrow(() => client.emit("error", late), "pg-pool re-emits on the pool; with no listener that is an uncaught error");
  });
} else {
  test("#238 integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
}

// --- AC2: failure cleanup removes only the directories the export created (nested --out) ---

// Makes the success audit insert fail, after both export files were written: the cleanup path.
async function rejectExportAudit(dataDir) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite"));
  try { db.exec("CREATE TRIGGER reject_export BEFORE INSERT ON audit_events WHEN NEW.action = 'data.exported' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END"); }
  finally { db.close(); }
}

test("#238 integration (SQLite, AC2): a nested --out under a fresh parent leaves no new directories when the audit write fails", async (t) => {
  const dataDir = await tempDir(t);
  await seedSqlite(dataDir, { name: SQLITE_PATIENT });
  await rejectExportAudit(dataDir);
  const before = (await readdir(dataDir)).sort();
  const out = path.join(dataDir, "fresh", "a", "b", "out");
  await assert.rejects(exportCollections({ dataDir, out }, { env: {} }), /could not commit/);
  assert.equal(existsSync(path.join(dataDir, "fresh")), false, "every directory the export created is removed");
  assert.deepEqual((await readdir(dataDir)).filter((name) => !name.startsWith("vetscribe.sqlite")).sort(),
    before.filter((name) => !name.startsWith("vetscribe.sqlite")));
});

test("#238 integration (SQLite, AC2): a pre-existing parent with other files is untouched when a nested --out export fails", async (t) => {
  const dataDir = await tempDir(t);
  await seedSqlite(dataDir, { name: SQLITE_PATIENT });
  await rejectExportAudit(dataDir);
  const parent = path.join(dataDir, "existing");
  await mkdir(path.join(parent, "kept"), { recursive: true });
  const { writeFile, readFile } = await import("node:fs/promises");
  await writeFile(path.join(parent, "operator-notes.txt"), "synthetic\n");
  const out = path.join(parent, "new", "deeper", "out");
  await assert.rejects(exportCollections({ dataDir, out }, { env: {} }), /could not commit/);
  assert.deepEqual((await readdir(parent)).sort(), ["kept", "operator-notes.txt"], "only the new directories are removed");
  assert.deepEqual(await readdir(path.join(parent, "kept")), [], "the existing empty directory is kept");
  assert.equal(await readFile(path.join(parent, "operator-notes.txt"), "utf8"), "synthetic\n");
});

// --- V-8: a leftover .clinic-id marker never binds an unbound authority through export ---

test("#238 integration (SQLite, AC2, V-8/#209): a leftover .clinic-id marker never binds; the binding check refuses with no meta change", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFile, writeFile } = await import("node:fs/promises");
  const dataDir = await tempDir(t);
  await seedSqlite(dataDir, { name: SQLITE_PATIENT }); // unbound
  const meta = () => { const db = new DatabaseSync(path.join(dataDir, "vetscribe.sqlite")); try { return db.prepare("SELECT key, value FROM meta ORDER BY key").all().map((row) => ({ ...row })); } finally { db.close(); } };
  const before = meta();
  assert.equal(before.some((row) => row.key === "clinic_id"), false);
  const marker = path.join(dataDir, ".clinic-id");
  await writeFile(marker, "north\n");
  const files = sqliteFingerprint(dataDir);
  const out = path.join(dataDir, "out");
  await assert.rejects(exportCollections({ dataDir, out }, { env: { VET_STORAGE: "sqlite", VET_CLINIC_ID: "north" } }), { code: "CLINIC_BINDING_MISMATCH" });
  assert.deepEqual(sqliteFingerprint(dataDir), files, "the SQLite files were not opened for writing");
  assert.deepEqual(meta(), before, "no binding row and no meta change");
  assert.equal(await readFile(marker, "utf8"), "north\n");
  assert.equal(existsSync(`${marker}.migrated`), false);
  assert.equal(existsSync(out), false);
});
