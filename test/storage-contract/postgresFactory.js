// PostgreSQL contract fixture: one throwaway schema, a NOLOGIN migrator role that owns it and a NOLOGIN
// app role per test. Every connection starts as the VET_PG_TEST_URL user and switches role at startup, so
// all adapter traffic runs with only the app role's privileges. No credentials are created or stored.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../../lib/store.js';
import { createPostgresAuthority, migratePostgres, APPEND_ONLY_TABLES } from '../../lib/storage/postgresAuthority.js';
import { AGENT_HOP_FLOOR_MIGRATION, AGENT_HOP_READER_FLOOR } from '../../lib/storage/migrationCompatibility.js';

export async function postgresFactory(t) {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `vet_${suffix}`, appRole = `app_${suffix}`, migratorRole = `migrator_${suffix}`;
  const url = process.env.VET_PG_TEST_URL;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'postgres-contract-'));
  await admin.query(`CREATE ROLE ${migratorRole} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  await admin.query(`CREATE ROLE ${appRole} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  await admin.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${migratorRole}`);
  const rolePool = (role, max) => new pg.Pool({ connectionString: url, options: `-c role=${role} -c search_path=${schema}`, max });
  const migrator = rolePool(migratorRole, 1);
  const probe = rolePool(appRole, 1); // privileged-probe connection for direct SQL as the app role
  const made = [];
  // Each authority owns its pool, because close() drains it (K2).
  const make = () => { const authority = createPostgresAuthority({ pool: rolePool(appRole, 2), schema }); made.push(authority); return authority; };
  const authority = make();
  t.after(async () => {
    for (const each of made) await each.close();
    await probe.end(); await migrator.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP ROLE ${appRole}`); await admin.query(`DROP ROLE ${migratorRole}`);
    await admin.end(); await rm(directory, { recursive: true, force: true });
  });
  await migratePostgres({ pool: migrator, schema, appRole });
  // Single-version contract fixtures start in the activated state. The mixed-version suite owns
  // a disposable database with real logins and exercises the operator command instead.
  await migrator.query(`UPDATE ${schema}.schema_migrations SET min_app_version = $1 WHERE version = $2`,
    [AGENT_HOP_READER_FLOOR, AGENT_HOP_FLOOR_MIGRATION]);
  await authority.ready();
  return {
    // #232: owner is the schema owner's connection, for fixture-only fault triggers (never adapter traffic).
    authority, directory, make, pool: probe, owner: migrator, schema,
    makeStore: () => createStore({ patientsPath: path.join(directory, 'patients.json'), visitsPath: path.join(directory, 'visits.json'), authority }),
    // Append-only is enforced twice: the app role lacks the grant (42501), and the owner hits the trigger.
    async rejectMutation(table, verb) {
      assert(APPEND_ONLY_TABLES.includes(table)); assert(['UPDATE', 'DELETE'].includes(verb));
      const column = { revisions: 'kind', audit_events: 'action', agent_messages: 'content', controlled_substance_log: 'units', catalog_flags: 'change', catalog_flag_acks: 'actor_id' }[table];
      const sql = verb === 'UPDATE' ? `UPDATE ${table} SET ${column} = ${column}` : `DELETE FROM ${table}`;
      await assert.rejects(probe.query(sql), error => error.code === '42501');
      await assert.rejects(migrator.query(sql), /append-only/);
    },
    async verifySecurity() {
      assert.equal((await probe.query('SELECT current_user AS name')).rows[0].name, appRole);
      assert.equal((await migrator.query('SELECT current_user AS name')).rows[0].name, migratorRole);
      for (const table of APPEND_ONLY_TABLES) {
        await this.rejectMutation(table, 'UPDATE'); await this.rejectMutation(table, 'DELETE');
        await assert.rejects(probe.query(`TRUNCATE ${table} CASCADE`), error => error.code === '42501');
        await assert.rejects(migrator.query(`TRUNCATE ${table} CASCADE`), /append-only/);
      }
      await assert.rejects(probe.query(`CREATE TABLE ${schema}.forbidden (id text)`), error => error.code === '42501');
      await assert.rejects(probe.query("UPDATE schema_migrations SET checksum='bad'"), error => error.code === '42501');
    },
    async tamperChecksum() { await migrator.query("UPDATE schema_migrations SET checksum='bad'"); },
    async verifyChecksums() {
      await migratePostgres({ pool: migrator, schema, appRole }); // idempotent deploy
      await this.tamperChecksum();
      const reopened = make();
      await assert.rejects(reopened.ready(), error => error.code === 'STORAGE_UNAVAILABLE' && /checksum/.test(error.cause.message));
      await assert.rejects(migratePostgres({ pool: migrator, schema, appRole }), /checksum/);
    },
  };
}
