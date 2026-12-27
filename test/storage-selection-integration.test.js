// #136 DB-03 integration: the selected authority behind a real store and the real HTTP app, and the
// migration job against a pool. The K2 adapter is a stub whose authority is a real SQLite authority,
// so every store operation crosses the port exactly as it will with PostgreSQL (#135).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createApp } from "../server.js";
import { createStore, AUTHORITY_FILE } from "../lib/store.js";
import { createSqliteAuthority } from "../lib/storage/sqliteAuthority.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { selectAuthority, configuredAuthority, databaseReadiness } from "../lib/storage/select.js";
import { runMigrate } from "../scripts/db-migrate.js";

const URL_SECRET = "postgres://vetscribe_app:s3cret-pw@db.internal:5432/vetscribe";
const PG_ENV = { VET_STORAGE: "postgres", DATABASE_URL: URL_SECRET };

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-136-"));
  const memory = path.join(directory, "memory");
  const database = path.join(directory, "database");
  await mkdir(memory);
  await mkdir(database);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { memory, database, paths: { patientsPath: path.join(memory, "patients.json"), visitsPath: path.join(memory, "visits.json") } };
}

function stubAdapter(databaseDir, state = { health: { ok: true, migrationVersion: "001-authority.sql" } }) {
  const pools = [];
  class Pool { constructor(options) { this.options = options; pools.push(this); } on() { return this; } async end() { this.ended = true; } }
  const loaders = {
    loadPg: async () => ({ default: { Pool } }),
    loadAdapter: async () => ({
      createPostgresAuthority: () => {
        const real = createSqliteAuthority({ directory: databaseDir, loadLegacy: async () => ({}), migrate: async () => {} });
        state.real = real;
        return real;
      },
      migratePostgres: async (options) => { state.migrated = options; if (state.migrateError) throw state.migrateError; },
      postgresHealth: async () => (typeof state.health === "function" ? state.health() : state.health),
    }),
  };
  return { loaders, pools, state };
}

async function serve(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); } };
}

test("AC3: VET_STORAGE unset or sqlite keeps the store on its default SQLite authority file", async (t) => {
  for (const env of [{}, { VET_STORAGE: "sqlite" }]) {
    const f = await fixture(t);
    const store = createStore({ ...f.paths, authority: selectAuthority(readStorageConfig(env)) });
    t.after(() => store.close());
    await store.upsertPatient({ name: "Rex", species: "dog" });
    assert.ok(existsSync(path.join(f.memory, AUTHORITY_FILE)), "the SQLite authority file sits in the memory directory as before");
    assert.equal((await store.listPatients()).length, 1);
    const running = await serve(createApp({ dataStore: store, env: {} }));
    t.after(() => running.close());
    const response = await fetch(`${running.url}/readyz`);
    assert.equal(response.status, 200);
    assert.deepEqual(Object.keys(await response.json()).sort(), ["catalog", "status"], "the SQLite readiness body is unchanged");
  }
  assert.equal(configuredAuthority({}), configuredAuthority({}), "the process-wide selection is memoised");
});

test("AC3/AC4: a postgres-selected authority serves the store and readiness reports the migration version", async (t) => {
  const f = await fixture(t);
  const stub = stubAdapter(f.database);
  const authority = selectAuthority(readStorageConfig({ ...PG_ENV, VET_PG_POOL_MAX: "4" }), stub.loaders);
  const store = createStore({ ...f.paths, authority });
  t.after(() => store.close());
  const created = await store.upsertPatient({ name: "Rex", species: "dog" });
  assert.deepEqual((await store.listPatients()).map(({ id }) => id), [created.id]);
  assert.ok(existsSync(path.join(f.database, AUTHORITY_FILE)), "writes went through the selected authority");
  assert.ok(!existsSync(path.join(f.memory, AUTHORITY_FILE)), "no default SQLite authority was opened");
  assert.equal(stub.pools.length, 1);
  assert.equal(stub.pools[0].options.max, 4);

  const running = await serve(createApp({ dataStore: store, env: {}, databaseHealth: () => databaseReadiness(authority) }));
  t.after(() => running.close());
  const ok = await fetch(`${running.url}/readyz`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.status, "ok");
  assert.deepEqual(body.database, { status: "ok", migrationVersion: "001-authority.sql" });
  const health = await fetch(`${running.url}/health`);
  assert.deepEqual((await health.json()).database, body.database, "/health is the same readiness alias");

  stub.state.health = { ok: false, migrationVersion: null, error: `connect ECONNREFUSED db.internal:5432 ${URL_SECRET}` };
  const down = await fetch(`${running.url}/readyz`);
  assert.equal(down.status, 503);
  const text = await down.text();
  assert.doesNotMatch(text, /db\.internal|s3cret|ECONNREFUSED|5432/);
  assert.deepEqual(JSON.parse(text).database, { status: "unavailable", migrationVersion: null });

  // The database answers but a later readiness check fails: 503, database still "ok". #209: a legacy .clinic-id no
  // longer affects readiness, so an unusable backup path (a file where the directory belongs) is the later check.
  stub.state.health = { ok: true, migrationVersion: "001-authority.sql" };
  await writeFile(path.join(f.memory, ".clinic-id"), "other-clinic\n");
  assert.equal((await fetch(`${running.url}/readyz`)).status, 200, "a leftover marker is ignored");
  const backups = path.join(f.memory, "backups");
  if (existsSync(backups)) await rename(backups, `${backups}.aside`);
  await writeFile(backups, "not a directory\n");
  const later = await fetch(`${running.url}/readyz`);
  assert.equal(later.status, 503);
  assert.deepEqual((await later.json()).database, { status: "ok", migrationVersion: "001-authority.sql" });
  await rm(path.join(f.memory, ".clinic-id"), { force: true });
  await rm(backups, { force: true });
  if (existsSync(`${backups}.aside`)) await rename(`${backups}.aside`, backups);

  stub.state.health = () => { throw new Error(`password authentication failed ${URL_SECRET}`); };
  const thrown = await fetch(`${running.url}/readyz`);
  assert.equal(thrown.status, 503);
  assert.doesNotMatch(await thrown.text(), /s3cret|password|db\.internal/);
});

test("AC4: /livez never touches the database", async (t) => {
  const f = await fixture(t);
  let touched = 0;
  const broken = { ready: async () => { touched++; throw new Error("down"); }, read: async () => { touched++; throw new Error("down"); },
    write: async () => { touched++; throw new Error("down"); }, probeWrite: async () => { touched++; throw new Error("down"); }, acquireLock: async () => { touched++; throw new Error("down"); }, close: async () => {} };
  const store = createStore({ ...f.paths, authority: broken });
  const running = await serve(createApp({ dataStore: store, env: {}, databaseHealth: async () => { touched++; return { status: "unavailable", migrationVersion: null }; } }));
  t.after(() => running.close());
  const live = await fetch(`${running.url}/livez`);
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: "ok" });
  assert.equal(touched, 0);
  assert.equal((await fetch(`${running.url}/readyz`)).status, 503);
  assert.ok(touched > 0, "readiness does check the database");
});

test("AC5: db:migrate runs the K2 migration once with the configured pool and always drains it", async (t) => {
  const f = await fixture(t);
  const stub = stubAdapter(f.database);
  const lines = [];
  await runMigrate({ env: { ...PG_ENV, VET_PG_STATEMENT_TIMEOUT_MS: "5000" }, ...stub.loaders, log: (line) => lines.push(line) });
  assert.equal(stub.pools.length, 1);
  assert.equal(stub.pools[0].options.statement_timeout, 5000);
  assert.equal(stub.state.migrated.pool, stub.pools[0]);
  assert.equal(stub.state.migrated.schema, "vetscribe");
  assert.equal(stub.pools[0].ended, true);
  assert.doesNotMatch(lines.join("\n"), /s3cret|db\.internal/);

  stub.state.migrateError = Object.assign(new Error(`connect ECONNREFUSED db.internal ${URL_SECRET}`), { code: "ECONNREFUSED" });
  await assert.rejects(runMigrate({ env: PG_ENV, ...stub.loaders, log: () => {} }), /ECONNREFUSED/);
  assert.equal(stub.pools[1].ended, true, "the pool drains after a failed migration too");

  await assert.rejects(runMigrate({ env: {}, ...stub.loaders, log: () => {} }), { message: "db:migrate requires VET_STORAGE=postgres" });
  await assert.rejects(runMigrate({ env: { ...PG_ENV, VET_PG_POOL_MAX: "0" }, ...stub.loaders, log: () => {} }),
    { message: "VET_PG_POOL_MAX must be an integer from 1 to 100" });
  assert.equal(stub.pools.length, 2, "invalid settings never open a pool");
});
