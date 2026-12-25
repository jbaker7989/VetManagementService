import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from '../../lib/store.js';
import { createSqliteAuthority } from '../../lib/storage/sqliteAuthority.js';

export async function sqliteFactory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'authority-contract-'));
  const make = () => createSqliteAuthority({ directory, loadLegacy: async () => ({}), migrate: async () => {} });
  const authority = make();
  await authority.ready();
  t.after(async () => { await authority.close(); await rm(directory, { recursive: true, force: true }); });
  return {
    authority, directory, make,
    makeStore: () => createStore({ patientsPath: path.join(directory, 'patients.json'), visitsPath: path.join(directory, 'visits.json'), authority }),
    // Adapters supply their own privileged corruption probe; the shared suite specifies the invariant.
    rejectMutation(table, verb) {
      const db = new DatabaseSync(authority.file);
      try {
        const column = { audit_events: 'action', agent_messages: 'content', controlled_substance_log: 'units',
          catalog_flags: 'change', catalog_flag_acks: 'actor_id' }[table];
        assertMutation(db, verb === 'UPDATE' ? `UPDATE ${table} SET ${column} = ${column}` : `DELETE FROM ${table}`);
      } finally { db.close(); }
    },
  };
}
function assertMutation(db, sql) {
  // Only fixture-owned fixed identifiers reach this SQL.
  try { db.exec(sql); } catch (error) {
    if (/append-only/.test(error.message)) return;
    throw error;
  }
  throw new Error(`Expected append-only rejection: ${sql}`);
}
