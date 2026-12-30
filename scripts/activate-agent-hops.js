#!/usr/bin/env node
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { readStorageConfig } from "../lib/storage/config.js";
import {
  AGENT_HOP_BRIDGE_LOGIN_PREFIX, AGENT_HOP_FLOOR_MIGRATION, AGENT_HOP_READER_FLOOR, AGENT_HOP_WRITE_GATE,
  APP_VERSION, LEGACY_APP_VERSION, loadMigrations, verifyLedger,
} from "../lib/storage/migrationCompatibility.js";
import { AGENT_HOP_READER_SESSION } from "../lib/storage/postgresAuthority.js";
import { openPool } from "../lib/storage/select.js";

const safeName = /^[a-z_][a-z0-9_]{0,62}$/;
const refused = (message) => Object.assign(new Error(message), { code: "AGENT_HOP_ACTIVATION_REFUSED" });

async function confirmReaderBoundary(client, schema, logins) {
  const { rows: [database] } = await client.query("SELECT oid, datdba FROM pg_database WHERE datname = current_database()");
  const { rows: eligible } = await client.query(`
    SELECT oid, rolname, rolcanlogin, has_schema_privilege(oid, $3, 'USAGE') AS uses_schema,
      has_table_privilege(oid, $4, 'SELECT') AS reads_messages,
      has_table_privilege(oid, $4, 'INSERT') AS writes_messages
    FROM pg_roles
    WHERE NOT rolsuper AND oid <> $1 AND has_database_privilege(oid, $2::oid, 'CONNECT')
  `, [database.datdba, database.oid, schema, `${schema}.agent_messages`]);
  if (eligible.some(({ rolname }) => !logins.includes(rolname))) {
    throw refused("old logins can still connect. Revoke database CONNECT from PUBLIC and all non-bridge clients.");
  }
  if (eligible.length !== logins.length || !eligible.some(({ writes_messages }) => writes_messages) ||
      eligible.some(({ rolcanlogin, uses_schema, reads_messages }) => !rolcanlogin || !uses_schema || !reads_messages)) {
    throw refused("bridge logins are missing database access, retained-message access or an app writer.");
  }

  // Check PostgreSQL's authenticated session identity, even when a client has issued SET ROLE.
  // NOLOGIN and CONNECT revocation do not close connections that are already established.
  const { rows: sessions } = await client.query(`
    SELECT s.usesysid, s.application_name FROM pg_stat_activity s
    LEFT JOIN pg_roles r ON r.oid = s.usesysid
    WHERE s.datid = $1 AND s.backend_type = 'client backend'
      AND s.usesysid IS DISTINCT FROM $2 AND r.rolsuper IS DISTINCT FROM true
  `, [database.oid, database.datdba]);
  if (sessions.some((session) => session.application_name !== AGENT_HOP_READER_SESSION ||
      !eligible.some(({ oid }) => oid === session.usesysid))) {
    throw refused("legacy or unconfirmed sessions are still connected. Stop their app and archive processes and drain their backends.");
  }
  if (eligible.some(({ oid }) => !sessions.some(({ usesysid }) => usesysid === oid))) {
    throw refused("at least one bridge login has no confirmed reader session. Check its deployed image and readiness.");
  }
}

export async function activateAgentHops({ pool, schema, logins }) {
  if (typeof schema !== "string" || !safeName.test(schema) || !logins.length ||
      new Set(logins).size !== logins.length ||
      logins.some((name) => !safeName.test(name) || !name.startsWith(AGENT_HOP_BRIDGE_LOGIN_PREFIX))) {
    throw refused(`supply distinct PostgreSQL bridge logins beginning with ${AGENT_HOP_BRIDGE_LOGIN_PREFIX}.`);
  }
  const expected = await loadMigrations();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`vetscribe:migrations:${schema}`]);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query("LOCK TABLE chain_heads IN EXCLUSIVE MODE");
    const { rows: ledger } = await client.query(
      "SELECT version, checksum, min_app_version, applied_app_version FROM schema_migrations ORDER BY version");
    if (!ledger.some(({ version }) => version === AGENT_HOP_FLOOR_MIGRATION)) {
      throw refused("apply the additive migration before activation.");
    }
    verifyLedger(ledger, expected, APP_VERSION);
    await confirmReaderBoundary(client, schema, logins);
    await client.query("UPDATE schema_migrations SET min_app_version = $1 WHERE version = $2 AND min_app_version = $3",
      [AGENT_HOP_READER_FLOOR, AGENT_HOP_FLOOR_MIGRATION, LEGACY_APP_VERSION]);
    const { rows: [gate] } = await client.query(AGENT_HOP_WRITE_GATE);
    if (gate?.enabled !== true) throw refused("the database did not confirm the active hop-write gate.");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function main(logins) {
  const config = readStorageConfig();
  if (config.storage !== "postgres") throw refused("activation requires PostgreSQL and the migration-owner connection.");
  const pool = await openPool(config);
  try {
    await activateAgentHops({ pool, schema: config.schema, logins });
    console.log(`Agent hop writes active at PostgreSQL reader floor ${AGENT_HOP_READER_FLOOR}.`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.code === "AGENT_HOP_ACTIVATION_REFUSED" ? `Agent hop activation refused: ${error.message}` :
      "Agent hop activation failed. Check migration-owner access and the applied PostgreSQL ledger.");
    process.exitCode = 1;
  });
}
