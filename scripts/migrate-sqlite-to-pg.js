#!/usr/bin/env node
// #141 DB-08: move a SQLite clinic authority to PostgreSQL, with proof that nothing was lost or altered.
//
//   npm run migrate:sqlite-to-pg -- --from <vetscribe.sqlite> [--to <DATABASE_URL>] [--dry-run]
//                                   [--schema vetscribe] [--archive-config <file>] [--batch-size 500]
//
// - The source is opened READ-ONLY, inside one read transaction (one consistent snapshot), and never written.
// - Every K2 registry table (lib/storage/tables.js) is copied in key order with its ids, sequences, timestamps,
//   revision history and hash-chain values exactly. A source table missing from the registry stops the run.
// - Resumable and idempotent: each batch commits together with its per-table progress (target meta key
//   `sqlite_migration`). A re-run first verifies the rows already copied, then continues; once complete, a re-run
//   only verifies.
// - Verification (fails the run on any mismatch): per-table row counts and SHA-256 of canonical rows, full audit,
//   agent-message and controlled-substance chain checks on the target, PostgreSQL chain heads, clinic binding
//   equality and, with --archive-config, `scripts/archive.js verify` against the existing archive.
// - Output is one JSON report that names tables and checks only: no row values, no hashes and never the URL.
//   Exit codes: 0 ok, 1 usage, 2 refused, 3 verification failed, 4 target or source unavailable / failed.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { AGENT_HOP_COLUMNS } from "../lib/agentMessages.js";
import { stableStringify } from "../lib/auditEvents.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { AGENT_HOP_WRITE_GATE } from "../lib/storage/migrationCompatibility.js";
import { endPool, openPool } from "../lib/storage/select.js";
import { AUTHORITY_TABLES, MIGRATION_META_KEY, chainVerifier, isSchemaVersionKey, unknownTables } from "../lib/storage/tables.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATIONS = path.join(ROOT, "lib/storage/migrations/pg");
const PAGE = 1000;
export const EXIT = Object.freeze({ ok: 0, usage: 1, refused: 2, integrity: 3, unavailable: 4 });

const usage = (message) => Object.assign(new Error(message), { code: "MIGRATE_USAGE" });
const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const ident = (name) => {
  if (!SCHEMA_NAME.test(name)) throw usage("--schema must be a plain lower-case PostgreSQL name");
  return `"${name}"`;
};

// Fixed messages only: no argument value (and so never the URL) is echoed.
export function parseMigrateArgs(argv, env = process.env) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
      from: { type: "string" }, to: { type: "string" }, "dry-run": { type: "boolean", default: false }, schema: { type: "string", default: "vetscribe" },
      "archive-config": { type: "string" }, "batch-size": { type: "string", default: "500" },
    } }));
  } catch {
    throw usage("usage: migrate:sqlite-to-pg -- --from <sqlite file> [--to <DATABASE_URL>] [--dry-run] [--schema <name>] [--archive-config <file>] [--batch-size <n>]");
  }
  if (!values.from) throw usage("--from <sqlite file> is required");
  const to = values.to ?? env.DATABASE_URL;
  if (!to) throw usage("--to <DATABASE_URL> (or DATABASE_URL) is required");
  try {
    readStorageConfig({ VET_STORAGE: "postgres", DATABASE_URL: to, VET_PG_SSL: env.VET_PG_SSL, VET_CLINIC_ID: env.VET_CLINIC_ID });
  } catch (error) {
    throw usage(/^(VET_|DATABASE_URL )/.test(error.message) ? error.message : "--to is not a valid PostgreSQL URL");
  }
  ident(values.schema);
  if (!/^\d{1,5}$/.test(values["batch-size"]) || Number(values["batch-size"]) < 1 || Number(values["batch-size"]) > 2000) throw usage("--batch-size must be 1 to 2000");
  return { from: path.resolve(values.from), to, dryRun: values["dry-run"], schema: values.schema,
    archiveConfig: values["archive-config"] ? path.resolve(values["archive-config"]) : null, batchSize: Number(values["batch-size"]) };
}

const refused = (code, extra = {}) => ({ ok: false, status: "refused", code, ...extra });
const digest = () => createHash("sha256");
const placeholders = (count, offset = 0) => Array.from({ length: count }, (_, i) => `$${i + 1 + offset}`).join(", ");

// ---- source (read-only SQLite) ----
function openSource(file) {
  if (!existsSync(file)) return { refusal: refused("SOURCE_UNAVAILABLE") };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("BEGIN"); // one snapshot for the whole run
    const check = db.prepare("PRAGMA quick_check").all();
    if (check.length !== 1 || Object.values(check[0])[0] !== "ok") return { db, refusal: refused("SOURCE_INTEGRITY") };
  } catch {
    try { db?.close(); } catch { /* not open */ }
    return { refusal: refused("SOURCE_UNAVAILABLE") };
  }
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  const unknown = unknownTables(tables);
  if (unknown.length) return { db, refusal: refused("SOURCE_UNKNOWN_TABLE", { tables: unknown.sort() }) };
  const present = new Set(tables);
  const meta = Object.fromEntries(db.prepare("SELECT key, value FROM meta").all().map((row) => [row.key, row.value]));
  if (!meta.migration_completed_at) return { db, refusal: refused("SOURCE_INCOMPLETE") };
  const tuple = (columns) => `(${columns.join(", ")})`;
  // Pages of canonical rows in key order, strictly after `after`, optionally up to and including `through`.
  const page = (entry, { after = null, through = null, limit = PAGE } = {}) => {
    if (!present.has(entry.name)) return [];
    const where = [];
    const args = [];
    if (after) { where.push(`${tuple(entry.sqliteOrder)} > (${entry.sqliteOrder.map(() => "?").join(", ")})`); args.push(...after); }
    if (through) { where.push(`${tuple(entry.sqliteOrder)} <= (${entry.sqliteOrder.map(() => "?").join(", ")})`); args.push(...through); }
    return db.prepare(`SELECT ${entry.sqliteSelect} FROM ${entry.name} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY ${entry.sqliteOrder.join(", ")} LIMIT ?`).all(...args, Math.min(limit, entry.pageLimit)).map((row) => entry.fromSqlite(row));
  };
  const columns = new Set(db.prepare("PRAGMA table_info(agent_messages)").all().map(({ name }) => name));
  const hopFields = AGENT_HOP_COLUMNS.filter((name) => columns.has(name));
  const hasAgentHops = hopFields.length > 0 &&
    Boolean(db.prepare(`SELECT 1 FROM agent_messages WHERE ${hopFields.map((name) => `${name} IS NOT NULL`).join(" OR ")} LIMIT 1`).get());
  return { db, page, meta, hasAgentHops, clinicId: meta.clinic_id ?? null };
}

// ---- target (PostgreSQL) ----
async function shippedMigrations() {
  const names = (await readdir(MIGRATIONS)).filter((name) => /^\d{3}-[a-z0-9-]+\.sql$/.test(name)).sort();
  return Promise.all(names.map(async (version) => ({ version, checksum: digest().update(await readFile(path.join(MIGRATIONS, version), "utf8")).digest("hex") })));
}

function targetReader(client) {
  const pgOrder = (entry) => entry.order.map((column) => (entry.integers.includes(column) ? column : `${column} COLLATE "C"`));
  const page = async (entry, { after = null, through = null, limit = PAGE } = {}) => {
    const where = [];
    const args = [];
    const order = pgOrder(entry);
    if (after) { where.push(`(${order.join(", ")}) > (${placeholders(after.length, args.length)})`); args.push(...after); }
    if (through) { where.push(`(${order.join(", ")}) <= (${placeholders(through.length, args.length)})`); args.push(...through); }
    args.push(Math.min(limit, entry.pageLimit));
    const { rows } = await client.query(`SELECT ${entry.columns.join(", ")} FROM ${entry.name} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY ${order.join(", ")} LIMIT $${args.length}`, args);
    return rows.map((row) => entry.fromPg(row));
  };
  return { page };
}

const keyOf = (entry, row) => entry.order.map((column) => row[column]);

// Count, SHA-256 and (for chained tables) the chain result over every non-skipped row, paging by key.
async function tableDigest(entry, page, { through = null } = {}) {
  const hash = digest();
  const chain = entry.chain ? chainVerifier(entry.chain) : null;
  let count = 0;
  for (let rows = await page(entry, { through }); rows.length; rows = await page(entry, { after: keyOf(entry, rows.at(-1)), through })) {
    for (const row of rows) {
      if (entry.skip(row)) continue;
      count++;
      hash.update(`${stableStringify(row)}\n`);
      chain?.add(row);
    }
  }
  return { count, checksum: hash.digest("hex"), chain };
}

async function inspectTarget(client, source) {
  const applied = await client.query("SELECT version, checksum FROM schema_migrations ORDER BY version").then((result) => result.rows, () => null);
  if (applied === null) return refused("TARGET_SCHEMA_OLDER");
  const shipped = await shippedMigrations();
  const appliedBy = new Map(applied.map((row) => [row.version, row.checksum]));
  if (shipped.some((migration) => !appliedBy.has(migration.version))) return refused("TARGET_SCHEMA_OLDER");
  if (applied.length !== shipped.length || shipped.some((migration) => appliedBy.get(migration.version) !== migration.checksum)) return refused("TARGET_SCHEMA_MISMATCH");
  const present = new Set((await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()")).rows.map((row) => row.table_name));
  if (AUTHORITY_TABLES.some((entry) => !present.has(entry.name)) || !present.has("chain_heads")) return refused("TARGET_SCHEMA_OLDER");
  const meta = Object.fromEntries((await client.query("SELECT key, value FROM meta")).rows.map((row) => [row.key, row.value]));
  for (const [key, value] of Object.entries(source.meta)) {
    if (isSchemaVersionKey(key) && !(Number(meta[key]) >= Number(value))) return refused("TARGET_SCHEMA_OLDER");
  }
  const targetClinic = meta.clinic_id ?? null;
  if (targetClinic !== null && targetClinic !== source.clinicId) return refused("TARGET_OTHER_CLINIC");
  let state = null;
  if (meta[MIGRATION_META_KEY] !== undefined) {
    try { state = JSON.parse(meta[MIGRATION_META_KEY]); } catch { return refused("TARGET_NOT_EMPTY"); }
    if (state?.clinicId !== source.clinicId) return refused("TARGET_OTHER_CLINIC");
    if (state.sourceImportedAt !== source.meta.migration_completed_at) return refused("TARGET_NOT_EMPTY");
    state.progress ??= {};
  } else {
    // Not started by this tool: only an empty target (schema seeds and, at most, the same clinic binding) is accepted.
    const extraMeta = Object.keys(meta).some((key) => !isSchemaVersionKey(key) && key !== "clinic_id");
    let rows = 0;
    for (const entry of AUTHORITY_TABLES) if (entry.name !== "meta") rows += Number((await client.query(`SELECT count(*) AS n FROM ${entry.name}`)).rows[0].n);
    if (extraMeta || rows > 0) return refused("TARGET_NOT_EMPTY");
  }
  return { state, targetClinic };
}

async function inTransaction(client, work) {
  await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  try {
    await client.query("LOCK TABLE chain_heads IN EXCLUSIVE MODE"); // same writer order as the adapter
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

const saveState = (client, state) => client.query(
  "INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [MIGRATION_META_KEY, JSON.stringify(state)]);

async function insertRows(client, entry, rows) {
  const values = [];
  const groups = rows.map((row) => {
    const start = values.length;
    for (const column of entry.columns) values.push(entry.json.includes(column) ? JSON.stringify(row[column]) : row[column]);
    return `(${placeholders(entry.columns.length, start)})`;
  });
  const conflict = entry.upsert ? ` ON CONFLICT (${entry.primaryKey.join(", ")}) DO UPDATE SET ${entry.columns.filter((c) => !entry.primaryKey.includes(c)).map((c) => `${c} = excluded.${c}`).join(", ")}` : "";
  await client.query(`INSERT INTO ${entry.name} (${entry.columns.join(", ")}) VALUES ${groups.join(", ")}${conflict}`, values);
}

// migrateSqliteToPg: the library entry point (the CLI and tests use it). Refusals and verification failures come
// back as a report; unexpected errors (and errors thrown by the afterBatch test hook) are thrown.
export async function migrateSqliteToPg({ from, pool, schema = "vetscribe", dryRun = false, batchSize = 500, verifyArchive = null, afterBatch = null }) {
  const source = openSource(from);
  try {
    if (source.refusal) return source.refusal;
    let client;
    try {
      client = await pool.connect();
      await client.query(`SET search_path TO ${ident(schema)}`);
    } catch {
      client?.release(true);
      return { ok: false, status: "unavailable", code: "TARGET_UNAVAILABLE" };
    }
    const lockKey = `vetscribe:sqlite-migration:${schema}`;
    let locked = false;
    try {
      locked = (await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [lockKey])).rows[0].ok;
      if (!locked) return refused("TARGET_BUSY");
      const target = targetReader(client);
      const inspected = await inspectTarget(client, source);
      if (inspected.status === "refused") return inspected;
      if (source.hasAgentHops && (await client.query(AGENT_HOP_WRITE_GATE)).rows[0]?.enabled !== true) {
        return refused("AGENT_HOP_ROLLOUT_PENDING");
      }
      let { state } = inspected;

      if (dryRun) {
        const tables = [];
        for (const entry of AUTHORITY_TABLES) {
          const sourceRows = (await tableDigest(entry, source.page)).count;
          const done = state?.completedAt ? sourceRows : (state?.progress?.[entry.name]?.rows ?? 0);
          tables.push({ table: entry.name, sourceRows, targetRows: (await tableDigest(entry, target.page)).count, toCopy: Math.max(0, sourceRows - done) });
        }
        return { ok: true, status: "dry_run", dryRun: true, resuming: !!state, tables, problems: [] };
      }

      const copied = Object.fromEntries(AUTHORITY_TABLES.map((entry) => [entry.name, 0]));
      if (!state) {
        state = { clinicId: source.clinicId, sourceImportedAt: source.meta.migration_completed_at, startedAt: new Date().toISOString(), progress: {} };
        await inTransaction(client, async () => {
          await saveState(client, state);
          if (source.clinicId !== null) await client.query("INSERT INTO meta (key, value) VALUES ('clinic_id', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [source.clinicId]);
        });
      }
      if (!state.completedAt) {
        for (const entry of AUTHORITY_TABLES) {
          const progress = state.progress[entry.name] ?? { after: null, rows: 0 };
          if (progress.after) {
            // Resume: the rows already copied must still equal the source before anything more is copied.
            const [have, want, all] = [await tableDigest(entry, target.page, { through: progress.after }), await tableDigest(entry, source.page, { through: progress.after }),
              await tableDigest(entry, target.page)];
            if (have.count !== progress.rows || want.count !== progress.rows || all.count !== progress.rows || have.checksum !== want.checksum) {
              return { ok: false, status: "failed", problems: [{ table: entry.name, check: "resume" }] };
            }
          }
          for (let rows = source.page(entry, { after: progress.after, limit: batchSize }); rows.length; rows = source.page(entry, { after: progress.after, limit: batchSize })) {
            const kept = rows.filter((row) => !entry.skip(row));
            const next = { after: keyOf(entry, rows.at(-1)), rows: progress.rows + kept.length };
            await inTransaction(client, async () => {
              if (kept.length) await insertRows(client, entry, kept);
              if (entry.chain && entry.chain !== "audit" && kept.length) await client.query("UPDATE chain_heads SET hash = $1 WHERE name = $2", [kept.at(-1).hash, entry.name]);
              await saveState(client, { ...state, progress: { ...state.progress, [entry.name]: next } });
            });
            Object.assign(progress, next);
            state.progress[entry.name] = { ...next };
            copied[entry.name] += kept.length;
            await afterBatch?.({ table: entry.name, rows: kept.length });
          }
        }
      }

      const report = await verify({ client, source, target, copied, verifyArchive });
      if (report.ok && !state.completedAt) {
        state.completedAt = new Date().toISOString();
        await inTransaction(client, () => saveState(client, state));
        report.status = "migrated";
      } else if (report.ok) {
        report.status = Object.values(copied).some(Boolean) ? "migrated" : "verified";
      }
      return report;
    } finally {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey]).catch(() => {});
      client.release();
    }
  } finally {
    try { source.db?.exec("COMMIT"); } catch { /* read transaction already ended */ }
    try { source.db?.close(); } catch { /* already closed */ }
  }
}

async function verify({ client, source, target, copied, verifyArchive }) {
  const problems = [];
  const tables = [];
  const chains = {};
  const heads = {};
  for (const entry of AUTHORITY_TABLES) {
    const [want, have] = [await tableDigest(entry, source.page), await tableDigest(entry, target.page)];
    const count = want.count === have.count ? "match" : "mismatch";
    const checksum = want.checksum === have.checksum ? "match" : "mismatch";
    if (count !== "match") problems.push({ table: entry.name, check: "count" });
    else if (checksum !== "match") problems.push({ table: entry.name, check: "checksum" });
    tables.push({ table: entry.name, sourceRows: want.count, targetRows: have.count, copied: copied[entry.name], count, checksum });
    if (have.chain) {
      const result = have.chain.result();
      chains[entry.name] = result.ok ? "ok" : "broken";
      if (!result.ok) problems.push({ table: entry.name, check: "chain" });
      if (entry.chain !== "audit") heads[entry.name] = have.chain.lastHash;
    }
  }
  const stored = Object.fromEntries((await client.query("SELECT name, hash FROM chain_heads")).rows.map((row) => [row.name, row.hash]));
  const headsOk = Object.entries(heads).every(([name, hash]) => (stored[name] ?? null) === hash);
  chains.chain_heads = headsOk ? "ok" : "mismatch";
  if (!headsOk) problems.push({ table: "chain_heads", check: "head" });
  const targetClinic = (await client.query("SELECT value FROM meta WHERE key = 'clinic_id'")).rows[0]?.value ?? null;
  const clinicBinding = targetClinic === source.clinicId ? "match" : "mismatch";
  if (clinicBinding !== "match") problems.push({ table: "meta", check: "clinic_binding" });
  let archive = "skipped";
  if (verifyArchive) {
    const lastTarget = Number((await client.query("SELECT coalesce(max(sequence), 0) AS n FROM audit_events")).rows[0].n);
    const result = await verifyArchive({ lastSequence: lastTarget, clinicId: source.clinicId }).catch(() => ({ ok: false }));
    if (!result?.ok) problems.push({ table: "archive", check: "verify" });
    else if (Number(result.lastSequence ?? 0) > lastTarget) problems.push({ table: "archive", check: "ahead_of_target" });
    archive = problems.some((problem) => problem.table === "archive") ? "failed" : "ok";
  }
  return { ok: problems.length === 0, status: problems.length ? "failed" : "verified", dryRun: false, tables, chains, clinicBinding, archive, problems };
}

// `scripts/archive.js verify` as its own process (operator identity from the environment), reduced to { ok, lastSequence }.
export function archiveVerifier(configFile, env = process.env) {
  return () => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts/archive.js"), "verify", "--config", configFile], { env, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.once("error", () => resolve({ ok: false }));
    child.once("exit", (code) => {
      try {
        const report = JSON.parse(stdout.trim().split("\n").at(-1));
        resolve({ ok: code === 0 && report.ok === true, lastSequence: report.lastSequence ?? 0 });
      } catch { resolve({ ok: false }); }
    });
  });
}

const reason = (error) => (typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : "MIGRATE_FAILED");

export async function runMigrateCli(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  let options;
  try {
    options = parseMigrateArgs(argv, env);
  } catch (error) {
    stderr.write(`migrate:sqlite-to-pg: ${error.code === "MIGRATE_USAGE" ? error.message : "invalid arguments"}\n`);
    return EXIT.usage;
  }
  let pool;
  let report;
  try {
    const config = readStorageConfig({ VET_STORAGE: "postgres", DATABASE_URL: options.to, VET_PG_SSL: env.VET_PG_SSL, VET_CLINIC_ID: env.VET_CLINIC_ID,
      VET_PG_POOL_MAX: "1", VET_PG_STATEMENT_TIMEOUT_MS: "600000" });
    pool = await openPool(config);
    report = await migrateSqliteToPg({ from: options.from, pool, schema: options.schema, dryRun: options.dryRun, batchSize: options.batchSize,
      verifyArchive: options.archiveConfig ? archiveVerifier(options.archiveConfig, env) : null });
  } catch (error) {
    report = { ok: false, status: "unavailable", code: reason(error) };
  } finally {
    await endPool(pool).catch(() => {});
  }
  stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.ok) return EXIT.ok;
  return { refused: EXIT.refused, failed: EXIT.integrity }[report.status] ?? EXIT.unavailable;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runMigrateCli(process.argv.slice(2));
}
