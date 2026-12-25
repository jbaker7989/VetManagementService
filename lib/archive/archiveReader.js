// #142 DB-09 archive reader on PostgreSQL: the #53 retained-table source, connected as the dedicated read-only
// `vetscribe_archive_reader` identity (VET_ARCHIVE_READER_DATABASE_URL), never the app or migrator role.
//
// Rows are read only through the authority port's read API (createAuthorityRetainedSource over a
// createPostgresAuthority on the reader's own pool: REPEATABLE READ READ ONLY transactions). Before the first row,
// the reader checks itself and fails closed with a value-free ArchiveError code:
//   ARCHIVE_READER_SCHEMA_DRIFT   the schema, an allowlisted table or an allowlisted column is missing
//   ARCHIVE_READER_PRIVILEGED     superuser, schema owner (or member), CREATE on the schema, or any write privilege
//   ARCHIVE_READER_GRANT_MISSING  no USAGE on the schema, or no SELECT on an allowlisted table (revoked grant)
//   ARCHIVE_READER_GRANT_DRIFT    it can read any table outside the allowlist
//   ARCHIVE_CLINIC_MISMATCH       the schema's clinic binding is not the configured clinic (tenant scope)
//   ARCHIVE_SOURCE_UNAVAILABLE    connection, login or query failure (details stay in the private cause)
// The catalog checks bind the schema name as a parameter; nothing is interpolated.
// The connection string is a secret: non-enumerable, never serialised, inspected or put in an error.
import { inspect } from "node:util";
import { archiveError } from "./errors.js";
import { createAuthorityRetainedSource } from "./authorityRetainedSource.js";
import { ARCHIVE_READER_TABLES, retainedEntry } from "../storage/retainedTables.js";
import { PG_SCHEMA, PG_SSL_MODES, pgPoolOptions } from "../storage/config.js";

export const ARCHIVE_READER_URL_ENV = "VET_ARCHIVE_READER_DATABASE_URL";
const blank = (value) => value === undefined || value === null || String(value).trim() === "";

// Same URL and TLS rules as DATABASE_URL (lib/storage/config.js), with a small fixed pool.
export function readArchiveReaderConfig(env = process.env) {
  const raw = env[ARCHIVE_READER_URL_ENV];
  if (blank(raw)) throw archiveError("ARCHIVE_READER_NOT_CONFIGURED");
  const ssl = blank(env.VET_PG_SSL) ? null : String(env.VET_PG_SSL).trim();
  if (ssl !== null && !PG_SSL_MODES.includes(ssl)) throw archiveError("ARCHIVE_CONFIG_INVALID");
  if (!blank(env.VET_CLINIC_ID) && ssl !== "require" && ssl !== "verify-full") throw archiveError("ARCHIVE_CONFIG_INVALID");
  const text = String(raw).trim();
  let url;
  try { url = new URL(text); } catch { url = null; }
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) throw archiveError("ARCHIVE_CONFIG_INVALID");
  if (ssl && [...url.searchParams.keys()].some((key) => /^ssl/i.test(key))) throw archiveError("ARCHIVE_CONFIG_INVALID");
  const visible = { schema: PG_SCHEMA, poolMax: 2, statementTimeoutMs: 30000, idleTimeoutMs: 30000, ssl };
  const config = { ...visible };
  Object.defineProperties(config, {
    databaseUrl: { value: text, enumerable: false },
    toJSON: { value: () => ({ ...visible }), enumerable: false },
    [inspect.custom]: { value: () => ({ ...visible }), enumerable: false },
  });
  return Object.freeze(config);
}

const ALLOWED = new Set(ARCHIVE_READER_TABLES.map(({ table }) => table));

// Pure decision over a catalog snapshot (see catalogSnapshot). null means the reader may read.
export function archiveReaderRefusal(snapshot) {
  const s = snapshot;
  if (!s || typeof s !== "object" || s.schemaExists !== true || !Array.isArray(s.tables) || !s.columns || typeof s.columns !== "object") {
    return "ARCHIVE_READER_SCHEMA_DRIFT";
  }
  if (s.superuser !== false || s.ownsSchema !== false || s.schemaCreate !== false || s.tables.some((t) => t.write !== false)) return "ARCHIVE_READER_PRIVILEGED";
  const byName = new Map(s.tables.map((t) => [t.name, t]));
  if (ARCHIVE_READER_TABLES.some(({ table }) => !byName.has(table))) return "ARCHIVE_READER_SCHEMA_DRIFT";
  if (s.schemaUsage !== true || ARCHIVE_READER_TABLES.some(({ table }) => byName.get(table).select !== true)) return "ARCHIVE_READER_GRANT_MISSING";
  if (s.tables.some((t) => !ALLOWED.has(t.name) && (t.select !== false || t.readable === true))) return "ARCHIVE_READER_GRANT_DRIFT";
  for (const { table, columns } of ARCHIVE_READER_TABLES) {
    const present = new Set(Array.isArray(s.columns[table]) ? s.columns[table] : []);
    if (columns.some((column) => !present.has(column))) return "ARCHIVE_READER_SCHEMA_DRIFT";
  }
  return null;
}

// Effective privileges of the CONNECTED role (inherited memberships included), from the system catalog only.
export async function catalogSnapshot(pool, schema) {
  const { rows: [role] } = await pool.query(`SELECT
      EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS schema_exists,
      (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS superuser,
      COALESCE((SELECT pg_has_role(current_user, nspowner, 'USAGE') FROM pg_namespace WHERE nspname = $1), false) AS owns_schema,
      COALESCE((SELECT has_schema_privilege(oid, 'CREATE') FROM pg_namespace WHERE nspname = $1), false) AS schema_create,
      COALESCE((SELECT has_schema_privilege(oid, 'USAGE') FROM pg_namespace WHERE nspname = $1), false) AS schema_usage`, [schema]);
  const { rows: tables } = await pool.query(`SELECT c.relname AS name,
      has_table_privilege(c.oid, 'SELECT') AS select,
      has_any_column_privilege(c.oid, 'SELECT') AS readable,
      has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        OR has_any_column_privilege(c.oid, 'INSERT, UPDATE, REFERENCES') AS write
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`, [schema]);
  const { rows: columns } = await pool.query(`SELECT c.relname AS table_name, a.attname AS column_name
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND c.relname = ANY($2::text[]) AND a.attnum > 0 AND NOT a.attisdropped`, [schema, [...ALLOWED]]);
  const byTable = {};
  for (const { table_name: table, column_name: column } of columns) (byTable[table] ??= []).push(column);
  return {
    schemaExists: role.schema_exists, superuser: role.superuser !== false, ownsSchema: role.owns_schema, schemaCreate: role.schema_create,
    schemaUsage: role.schema_usage, tables, columns: byTable,
  };
}

// The retained source interface of openRetainedSource / createAuthorityRetainedSource (tables, listRows, close),
// async. Pass `config` (readArchiveReaderConfig) or an existing reader `pool` (tests). close() drains the pool.
export function openArchiveReaderSource({ config, pool, schema = config?.schema ?? PG_SCHEMA, clinicId,
  loadPg = () => import("pg"), loadAdapter = () => import("../storage/postgresAuthority.js") } = {}) {
  if (!pool && !config?.databaseUrl) throw archiveError("ARCHIVE_READER_NOT_CONFIGURED");
  let opened;
  let checked;
  let closed = false;
  const open = () => {
    opened ??= (async () => {
      let readerPool = pool;
      if (!readerPool) {
        const module = await loadPg();
        const Pool = module?.default?.Pool ?? module?.Pool;
        readerPool = new Pool(pgPoolOptions(config));
        readerPool.on("error", () => {}); // idle-client failures surface on the next query, without details
      }
      const { createPostgresAuthority } = await loadAdapter();
      const authority = createPostgresAuthority({ pool: readerPool, schema });
      return { pool: readerPool, authority, source: createAuthorityRetainedSource({ authority }) };
    })();
    return opened;
  };
  const preflight = () => {
    checked ??= (async () => {
      if (closed) throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE");
      let reader;
      let snapshot;
      try {
        reader = await open();
        snapshot = await catalogSnapshot(reader.pool, schema);
      } catch (error) {
        throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE", error);
      }
      const refusal = archiveReaderRefusal(snapshot);
      if (refusal) throw archiveError(refusal);
      let bound;
      try { bound = await reader.authority.read(async (tx) => await tx.getMeta("clinic_id")); } catch (error) { throw archiveError("ARCHIVE_SOURCE_UNAVAILABLE", error); }
      if (typeof clinicId !== "string" || bound !== clinicId) throw archiveError("ARCHIVE_CLINIC_MISMATCH");
      return reader.source;
    })();
    return checked;
  };
  return {
    preflight: async () => { await preflight(); },
    async tables() { return (await preflight()).tables(); },
    async listRows(table, options) {
      if (!retainedEntry(table)) throw new TypeError("Not a retained table");
      return (await preflight()).listRows(table, options);
    },
    async close() {
      closed = true;
      if (!opened) return;
      let reader;
      try { reader = await opened; } catch { return; }
      await reader.authority.close().catch(() => {});
    },
  };
}
