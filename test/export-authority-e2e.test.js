// #238 END-TO-END: `npm run export` as a child process, with a conflicting historical SQLite clinic ("SQLite patient")
// in the data directory and different data ("PostgreSQL patient") in the configured PostgreSQL authority.
// Always: the fake-pg hooks (real configuration and selection; the driver and adapter are fakes over a SQLite
// authority in FAKE_PG_DIR), a real but unreachable PostgreSQL, and the production SQLite decision (plan.md D3).
// With VET_PG_TEST_URL: a real throwaway PostgreSQL 16 database. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { createStore } from "../lib/store.js";
import { PG_PATIENT, SQLITE_PATIENT, exportNames, seed, seedSqlite, sqliteFingerprint, storePaths, tempDir } from "./helpers/exportFixtures.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOKS = path.join(ROOT, "test/helpers/fake-pg-hooks.js");
const SECRET = "e2e-238-s3cret";
const FAKE_URL = `postgres://vetscribe_app:${SECRET}@db-238.internal:5432/vetscribe`;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|DATABASE_URL$|FAKE_PG_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/.test(key)));

function npmExport(args, env) {
  return new Promise((resolve) => {
    execFile("npm", ["run", "--silent", "export", "--", "--format", "json", ...args], { cwd: ROOT, env: { ...cleanEnv(), ...env } },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: `${stdout}${stderr}` }));
  });
}

const exportedEvents = async (store) => {
  try { return (await store.listAuditEvents({ action: "data.exported" })).map((event) => [event.outcome, event.clinicId, event.metadata]); }
  finally { await store.close(); }
};
const SUCCESS = ["success", "north", { patientCount: 1, visitCount: 1, format: "json" }];

async function conflicting(t) {
  const dataDir = await tempDir(t, "vet-238-e2e-data-");
  await seedSqlite(dataDir, { name: SQLITE_PATIENT, clinicId: "north" });
  return { dataDir, out: path.join(dataDir, "out"), before: sqliteFingerprint(dataDir) };
}

test("#238 e2e (fake PostgreSQL driver, AC1/AC4): npm run export with VET_STORAGE=postgres exports only the PostgreSQL patient and audits there", async (t) => {
  const { dataDir, out, before } = await conflicting(t);
  const pgDir = await tempDir(t, "vet-238-e2e-pg-");
  await seed(createStore(storePaths(pgDir)), { name: PG_PATIENT, clinicId: "north" });
  const run = await npmExport(["--data-dir", dataDir, "--out", out], {
    NODE_OPTIONS: `--import ${HOOKS}`, FAKE_PG_DIR: pgDir, VET_MODE: "production", VET_CLINIC_ID: "north",
    VET_STORAGE: "postgres", DATABASE_URL: FAKE_URL, VET_PG_SSL: "require",
  });
  assert.equal(run.code, 0, run.output);
  assert.match(run.output, /Exported 1 patients and 1 visits \(data\.exported\)/);
  assert.match(run.output, /fake-pg: pool drained/, "the pool is drained when export closes the store");
  assert.doesNotMatch(run.output, new RegExp(`${SECRET}|db-238\\.internal`));
  assert.deepEqual(exportNames(out), [PG_PATIENT]);
  assert.deepEqual(await exportedEvents(createStore(storePaths(pgDir))), [SUCCESS]);
  assert.deepEqual(sqliteFingerprint(dataDir), before, "the historical SQLite file is unchanged");
  assert.deepEqual(await exportedEvents(createStore(storePaths(dataDir))), []);
});

test("#238 e2e (fake PostgreSQL driver, AC1): a fresh PostgreSQL volume with no SQLite file exports and creates no SQLite database", async (t) => {
  const dataDir = await tempDir(t, "vet-238-e2e-fresh-");
  const pgDir = await tempDir(t, "vet-238-e2e-pg-");
  await seed(createStore(storePaths(pgDir)), { name: PG_PATIENT, clinicId: "north" });
  const out = path.join(dataDir, "out");
  const run = await npmExport(["--data-dir", dataDir, "--out", out], {
    NODE_OPTIONS: `--import ${HOOKS}`, FAKE_PG_DIR: pgDir, VET_STORAGE: "postgres", DATABASE_URL: FAKE_URL, VET_PG_SSL: "require", VET_CLINIC_ID: "north",
  });
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(exportNames(out), [PG_PATIENT]);
  assert.deepEqual(sqliteFingerprint(dataDir), {});
});

test("#238 e2e (real driver, AC2): an unreachable PostgreSQL refuses with exit 1, no files, no SQLite database and no credentials", async (t) => {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve)); // nothing listens on this port now
  const dataDir = await tempDir(t, "vet-238-e2e-down-");
  const out = path.join(dataDir, "out");
  const run = await npmExport(["--data-dir", dataDir, "--out", out], {
    VET_STORAGE: "postgres", DATABASE_URL: `postgres://vetscribe_app:${SECRET}@127.0.0.1:${port}/vetscribe`, VET_PG_SSL: "disable",
  });
  assert.equal(run.code, 1, run.output);
  assert.match(run.output, /Export failed\./);
  assert.doesNotMatch(run.output, new RegExp(`${SECRET}|vetscribe_app|127\\.0\\.0\\.1|:${port}`));
  assert.equal(existsSync(out), false);
  assert.deepEqual(sqliteFingerprint(dataDir), {}, "no SQLite database was created");
});

test("#238 e2e (SQLite, AC3 decision D3): production export needs VET_STORAGE explicitly; with VET_STORAGE=sqlite it exports SQLite", async (t) => {
  const { dataDir, out, before } = await conflicting(t);
  const production = { VET_MODE: "production", VET_CLINIC_ID: "north" };
  const refused = await npmExport(["--data-dir", dataDir, "--out", out], production);
  assert.equal(refused.code, 1, refused.output);
  assert.equal(existsSync(out), false);
  assert.deepEqual(sqliteFingerprint(dataDir), before, "the refusal did not open the SQLite file");
  const allowed = await npmExport(["--data-dir", dataDir, "--out", out], { ...production, VET_STORAGE: "sqlite" });
  assert.equal(allowed.code, 0, allowed.output);
  assert.deepEqual(exportNames(out), [SQLITE_PATIENT]);
  assert.deepEqual(await exportedEvents(createStore(storePaths(dataDir))), [SUCCESS]);
});

const url = process.env.VET_PG_TEST_URL;
if (url) {
  test("#238 e2e (PostgreSQL 16, AC1/AC4): npm run export reads the real PostgreSQL authority, not the conflicting SQLite file", async (t) => {
    const { throwawayPostgres } = await import("./helpers/exportFixtures.js");
    const pg = await throwawayPostgres(t);
    const pgDir = await tempDir(t, "vet-238-e2e-pgdir-");
    await seed(pg.store(pgDir), { name: PG_PATIENT });
    const dataDir = await tempDir(t, "vet-238-e2e-data-");
    await seedSqlite(dataDir, { name: SQLITE_PATIENT });
    const before = sqliteFingerprint(dataDir);
    const out = path.join(dataDir, "out");
    const run = await npmExport(["--data-dir", dataDir, "--out", out], pg.env);
    assert.equal(run.code, 0, run.output);
    for (const value of [pg.password, pg.database, `${pg.host}:${pg.port}`]) assert.ok(!run.output.includes(value), "no connection details in output");
    assert.deepEqual(exportNames(out), [PG_PATIENT]);
    assert.deepEqual(await exportedEvents(pg.store(pgDir)), [["success", null, { patientCount: 1, visitCount: 1, format: "json" }]]);
    assert.deepEqual(sqliteFingerprint(dataDir), before, "the SQLite file is byte-for-byte unchanged");
    assert.deepEqual(await exportedEvents(createStore(storePaths(dataDir))), []);
  });
} else {
  test("#238 e2e (PostgreSQL 16) skipped: set VET_PG_TEST_URL to run npm run export against PostgreSQL 16", { skip: true }, () => {});
}
