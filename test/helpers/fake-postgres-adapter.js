// #136 e2e fake of the K2 adapter (lib/storage/postgresAuthority.js from #135). Its authority is a real
// SQLite authority in FAKE_PG_DIR, so every store operation still crosses the authority port.
import { writeSync } from "node:fs";
import { createSqliteAuthority } from "../../lib/storage/sqliteAuthority.js";

export function createPostgresAuthority({ pool, schema = "vetscribe" }) {
  if (!pool) throw new Error("fake adapter expects a configured pool");
  writeSync(1, `fake-pg: authority schema=${schema}\n`);
  return createSqliteAuthority({ directory: process.env.FAKE_PG_DIR, loadLegacy: async () => ({}), migrate: async () => {} });
}

export async function migratePostgres({ pool, schema = "vetscribe" }) {
  if (!pool) throw new Error("fake adapter expects a configured pool");
  // A driver error can carry connection details; db-migrate must never print them.
  if (process.env.FAKE_PG_MIGRATE_FAIL) throw Object.assign(new Error(`connect ECONNREFUSED ${pool.options.connectionString}`), { code: "ECONNREFUSED" });
  writeSync(1, `fake-pg: migrated schema=${schema}\n`);
}

export async function postgresHealth() {
  if (process.env.FAKE_PG_HEALTH === "down") return { ok: false, migrationVersion: null };
  return { ok: true, migrationVersion: "001-authority.sql" };
}
