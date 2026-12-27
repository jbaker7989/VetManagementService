// Independent combined-batch gate: migration 004 and DB-09 grants must survive the same runner/replay.
import test from "node:test";
import assert from "node:assert/strict";
import { readerFixture, PG_SKIP, SCHEMA } from "./helpers/archiveReaderPg.js";
import { CATALOG_IMMUTABLE_TABLES, NO_DELETE_TABLES } from "../lib/storage/postgresAuthority.js";
import { AUTHORITY_TABLES } from "../lib/storage/tables.js";
import { ARCHIVE_READER_TABLES } from "../lib/storage/retainedTables.js";

test("batch #138/#142: replay preserves all catalog/roster protections and excludes every unrelated registry table from the reader", { skip: PG_SKIP }, async (t) => {
  const f = await readerFixture(t);
  const app = f.pool("app");
  const reader = f.pool("reader");
  const allowed = new Set(ARCHIVE_READER_TABLES.map(({ table }) => table));
  for (let replay = 0; replay < 2; replay++) {
    await f.runMigrate();
    const migrations = (await app.query(`SELECT version FROM ${SCHEMA}.schema_migrations ORDER BY version`)).rows.map(({ version }) => version);
    assert.equal(migrations.at(-1), "008-agent-hops.sql"); // #56 MA-14; 007 is #180/#253's chat transcripts
    assert.equal(new Set(migrations.map((name) => name.slice(0, 3))).size, migrations.length);
    for (const { name } of AUTHORITY_TABLES) {
      if (allowed.has(name)) await reader.query(`SELECT 1 FROM ${SCHEMA}.${name} LIMIT 0`);
      else await assert.rejects(reader.query(`SELECT 1 FROM ${SCHEMA}.${name} LIMIT 0`), { code: "42501" }, name);
    }
    for (const table of [...CATALOG_IMMUTABLE_TABLES, ...NO_DELETE_TABLES]) {
      for (const verb of ["DELETE FROM", "TRUNCATE"]) {
        await assert.rejects(app.query(`${verb} ${SCHEMA}.${table}`), { code: "42501" }, `${verb} ${table}`);
      }
    }
    for (const table of CATALOG_IMMUTABLE_TABLES) {
      const { rows: [privileges] } = await app.query("SELECT has_table_privilege(current_user, $1, 'UPDATE') AS update", [`${SCHEMA}.${table}`]);
      assert.equal(privileges.update, false, table);
    }
  }
});

test("batch #138/#142: invalid reader rolls back migration 004, its registry tables and all app grants on a fresh schema", { skip: PG_SKIP }, async (t) => {
  const f = await readerFixture(t, { migrate: false });
  await assert.rejects(f.runMigrate({ archiveReaderRole: f.roles.app }), /archive reader role/);
  const { rows } = await f.admin.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [SCHEMA]);
  assert.deepEqual(rows, []);
  await f.runMigrate();
  assert.equal((await f.pool("app").query(`SELECT count(*)::int AS n FROM ${SCHEMA}.catalog_versions`)).rows[0].n, 0);
});
