// #142 DB-09 UNIT: the retained-table inventory and five-year policy are unchanged, every append-only table is
// classified with no purge rule, the archive reader's allowlist is exact, and the reader's fail-closed decisions
// (from a catalog snapshot) and its secret configuration are value-free. No database. Synthetic values only.
import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import {
  RETAINED_TABLES, RETAINED_COLUMNS, minRetentionDays,
  ARCHIVE_READER_ROLE, ARCHIVE_READER_TABLES, RETENTION_INVENTORY, retentionProblems,
} from "../lib/storage/retainedTables.js";
import { APPEND_ONLY_TABLES } from "../lib/storage/postgresAuthority.js";
import { readArchiveReaderConfig, archiveReaderRefusal } from "../lib/archive/archiveReader.js";
import { archiveReaderGrantStatements } from "../lib/storage/archiveReaderGrants.js";
import { ArchiveError } from "../lib/archive/errors.js";

test("db09-unit: the #53 retained tables and the five-year policy are exactly unchanged", () => {
  assert.deepEqual(RETAINED_TABLES, [
    { table: "agent_messages", archiveClass: "agent-messages", minYears: 5 },
    { table: "controlled_substance_log", archiveClass: "controlled-substances", minYears: 5 },
  ]);
  assert.ok(Object.isFrozen(RETAINED_TABLES) && RETAINED_TABLES.every(Object.isFrozen));
  assert.equal(minRetentionDays(5), 1827);
  assert.deepEqual(Object.keys(RETAINED_COLUMNS), ["agent_messages", "controlled_substance_log"]);
});

test("db09-unit: the archive reader allowlist is exactly the retained tables, audit, binding and migrations", () => {
  assert.equal(ARCHIVE_READER_ROLE, "vetscribe_archive_reader");
  assert.deepEqual(ARCHIVE_READER_TABLES.map(({ table, purpose }) => [table, purpose]), [
    ["agent_messages", "retained"], ["controlled_substance_log", "retained"], ["audit_events", "audit"],
    ["meta", "binding"], ["schema_migrations", "migrations"],
  ]);
  assert.ok(Object.isFrozen(ARCHIVE_READER_TABLES) && ARCHIVE_READER_TABLES.every(Object.isFrozen));
  // Every retained table is readable with every allowlisted column (seq is the archive sequence).
  for (const { table } of RETAINED_TABLES) {
    const entry = ARCHIVE_READER_TABLES.find((e) => e.table === table);
    assert.deepEqual(entry.columns, ["seq", ...RETAINED_COLUMNS[table]]);
  }
  // Nothing clinical, credential-bearing or operational beyond retention is on the list.
  for (const forbidden of ["records", "revisions", "staff_sessions", "oidc_states", "chat_sessions", "snapshots", "archive_checkpoints", "alerts", "leases", "requests"]) {
    assert.ok(!ARCHIVE_READER_TABLES.some((e) => e.table === forbidden), forbidden);
  }
});

test("db09-unit: every append-only table is classified, retained tables are append-only, and nothing has a purge rule", () => {
  assert.deepEqual(retentionProblems({ appendOnlyTables: APPEND_ONLY_TABLES }), []);
  assert.deepEqual(RETENTION_INVENTORY.map((e) => e.table).sort(), [...APPEND_ONLY_TABLES].sort());
  assert.ok(RETENTION_INVENTORY.every((e) => e.purge === false));
  assert.deepEqual(RETENTION_INVENTORY.filter((e) => e.retention === "retained-5y").map((e) => e.table), RETAINED_TABLES.map((e) => e.table));

  // A new append-only table nobody classified is refused.
  assert.deepEqual(retentionProblems({ appendOnlyTables: [...APPEND_ONLY_TABLES, "roster_history"] }), [{ code: "RETENTION_UNCLASSIFIED", table: "roster_history" }]);
  // A retained table that lost its append-only protection is refused.
  assert.deepEqual(retentionProblems({ appendOnlyTables: APPEND_ONLY_TABLES.filter((t) => t !== "controlled_substance_log") }),
    [{ code: "RETENTION_NOT_APPEND_ONLY", table: "controlled_substance_log" }]);
  // A purge rule, an unknown inventory class, or a retained entry under five years is refused.
  const inventory = RETENTION_INVENTORY.map((e) => (e.table === "audit_events" ? { ...e, purge: true } : e));
  assert.deepEqual(retentionProblems({ appendOnlyTables: APPEND_ONLY_TABLES, inventory }), [{ code: "RETENTION_PURGE_RULE", table: "audit_events" }]);
  const unknown = RETENTION_INVENTORY.map((e) => (e.table === "revisions" ? { ...e, retention: "30-days" } : e));
  assert.deepEqual(retentionProblems({ appendOnlyTables: APPEND_ONLY_TABLES, inventory: unknown }), [{ code: "RETENTION_UNCLASSIFIED", table: "revisions" }]);
  const short = RETAINED_TABLES.map((e) => (e.table === "agent_messages" ? { ...e, minYears: 4 } : e));
  assert.deepEqual(retentionProblems({ appendOnlyTables: APPEND_ONLY_TABLES, retained: short }), [{ code: "RETENTION_POLICY_CHANGED", table: "agent_messages" }]);
  const extra = [...RETAINED_TABLES, { table: "visits", archiveClass: "visits", minYears: 5 }];
  assert.deepEqual(retentionProblems({ appendOnlyTables: APPEND_ONLY_TABLES, retained: extra }),
    [{ code: "RETENTION_NOT_APPEND_ONLY", table: "visits" }, { code: "RETENTION_UNCLASSIFIED", table: "visits" }]);
});

test("db09-unit: grant statements revoke everything first, then grant SELECT on the allowlist only; identifiers are validated", () => {
  const sql = archiveReaderGrantStatements({ schema: "vetscribe", role: "vetscribe_archive_reader" });
  assert.deepEqual(sql.slice(0, 4), [
    'REVOKE ALL ON ALL TABLES IN SCHEMA "vetscribe" FROM "vetscribe_archive_reader"',
    'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "vetscribe" FROM "vetscribe_archive_reader"',
    'REVOKE ALL ON SCHEMA "vetscribe" FROM "vetscribe_archive_reader"',
    'GRANT USAGE ON SCHEMA "vetscribe" TO "vetscribe_archive_reader"',
  ]);
  assert.deepEqual(sql.slice(4), ARCHIVE_READER_TABLES.map(({ table }) => `GRANT SELECT ON "vetscribe"."${table}" TO "vetscribe_archive_reader"`));
  assert.ok(!sql.some((s) => /GRANT\s+(?!USAGE|SELECT)/.test(s)), "only USAGE and SELECT are ever granted");
  for (const bad of ['x"; DROP TABLE agent_messages; --', "Reader", "", "a b", "1reader", "x".repeat(64)]) {
    assert.throws(() => archiveReaderGrantStatements({ schema: "vetscribe", role: bad }), /Invalid PostgreSQL identifier/);
    assert.throws(() => archiveReaderGrantStatements({ schema: bad, role: "vetscribe_archive_reader" }), /Invalid PostgreSQL identifier/);
  }
});

const healthy = () => ({
  schemaExists: true, superuser: false, ownsSchema: false, schemaCreate: false, schemaUsage: true,
  tables: [...ARCHIVE_READER_TABLES.map(({ table }) => ({ name: table, select: true, write: false })),
    { name: "records", select: false, write: false }, { name: "staff_sessions", select: false, write: false }],
  columns: Object.fromEntries(ARCHIVE_READER_TABLES.map(({ table, columns }) => [table, [...columns, "extra_column_is_fine"]])),
});
const tweak = (fn) => { const s = healthy(); fn(s); return s; };
const table = (s, name) => s.tables.find((t) => t.name === name);

test("db09-unit: the reader refuses (fail closed) on every privilege, grant, schema and drift problem", () => {
  assert.equal(archiveReaderRefusal(healthy()), null);
  assert.equal(archiveReaderRefusal(tweak((s) => { s.schemaExists = false; s.tables = []; s.columns = {}; })), "ARCHIVE_READER_SCHEMA_DRIFT");
  assert.equal(archiveReaderRefusal(tweak((s) => { s.superuser = true; })), "ARCHIVE_READER_PRIVILEGED");
  assert.equal(archiveReaderRefusal(tweak((s) => { s.ownsSchema = true; })), "ARCHIVE_READER_PRIVILEGED");
  assert.equal(archiveReaderRefusal(tweak((s) => { s.schemaCreate = true; })), "ARCHIVE_READER_PRIVILEGED");
  // Write on ANY table, allowlisted or not (the app role, or a reader that inherited it).
  assert.equal(archiveReaderRefusal(tweak((s) => { table(s, "agent_messages").write = true; })), "ARCHIVE_READER_PRIVILEGED");
  assert.equal(archiveReaderRefusal(tweak((s) => { table(s, "records").write = true; })), "ARCHIVE_READER_PRIVILEGED");
  // A missing (or revoked) SELECT on an allowlisted table.
  assert.equal(archiveReaderRefusal(tweak((s) => { table(s, "controlled_substance_log").select = false; })), "ARCHIVE_READER_GRANT_MISSING");
  assert.equal(archiveReaderRefusal(tweak((s) => { table(s, "schema_migrations").select = false; })), "ARCHIVE_READER_GRANT_MISSING");
  assert.equal(archiveReaderRefusal(tweak((s) => { s.schemaUsage = false; })), "ARCHIVE_READER_GRANT_MISSING");
  assert.equal(archiveReaderRefusal(tweak((s) => { delete s.schemaUsage; })), "ARCHIVE_READER_GRANT_MISSING");
  // Grant drift: SELECT on anything outside the allowlist, including a column-level grant.
  assert.equal(archiveReaderRefusal(tweak((s) => { table(s, "staff_sessions").select = true; })), "ARCHIVE_READER_GRANT_DRIFT");
  assert.equal(archiveReaderRefusal(tweak((s) => { table(s, "records").readable = true; })), "ARCHIVE_READER_GRANT_DRIFT");
  // Table drift: an allowlisted table is gone, or lost an allowlisted column.
  assert.equal(archiveReaderRefusal(tweak((s) => { s.tables = s.tables.filter((t) => t.name !== "agent_messages"); delete s.columns.agent_messages; })), "ARCHIVE_READER_SCHEMA_DRIFT");
  assert.equal(archiveReaderRefusal(tweak((s) => { s.columns.controlled_substance_log = s.columns.controlled_substance_log.filter((c) => c !== "hash"); })), "ARCHIVE_READER_SCHEMA_DRIFT");
  // Malformed input never passes.
  assert.equal(archiveReaderRefusal(null), "ARCHIVE_READER_SCHEMA_DRIFT");
  assert.equal(archiveReaderRefusal({}), "ARCHIVE_READER_SCHEMA_DRIFT");
});

test("db09-unit: reader configuration is a secret, validated like DATABASE_URL, and errors are value-free codes", () => {
  const secret = "s3cret-synthetic-password";
  const url = `postgres://reader:${secret}@db.internal:5432/clinic`;
  const config = readArchiveReaderConfig({ VET_ARCHIVE_READER_DATABASE_URL: url, VET_PG_SSL: "verify-full" });
  assert.equal(config.databaseUrl, url);
  assert.equal(config.ssl, "verify-full");
  for (const shown of [JSON.stringify(config), inspect(config, { depth: 5, showHidden: false }), String(Object.keys(config)), JSON.stringify({ ...config })]) {
    assert.ok(!shown.includes(secret) && !shown.includes("db.internal"), shown);
  }
  const code = (env) => { try { readArchiveReaderConfig(env); return null; } catch (error) { assert.ok(error instanceof ArchiveError); assert.ok(!error.message.includes(secret)); return error.code; } };
  assert.equal(code({}), "ARCHIVE_READER_NOT_CONFIGURED");
  assert.equal(code({ VET_ARCHIVE_READER_DATABASE_URL: "   " }), "ARCHIVE_READER_NOT_CONFIGURED");
  assert.equal(code({ VET_ARCHIVE_READER_DATABASE_URL: `mysql://reader:${secret}@db/x` }), "ARCHIVE_CONFIG_INVALID");
  assert.equal(code({ VET_ARCHIVE_READER_DATABASE_URL: `not a url ${secret}` }), "ARCHIVE_CONFIG_INVALID");
  // URL ssl options must not weaken VET_PG_SSL (same rule as DATABASE_URL).
  assert.equal(code({ VET_ARCHIVE_READER_DATABASE_URL: `${url}?sslmode=disable`, VET_PG_SSL: "require" }), "ARCHIVE_CONFIG_INVALID");
  assert.equal(code({ VET_ARCHIVE_READER_DATABASE_URL: url, VET_PG_SSL: "maybe" }), "ARCHIVE_CONFIG_INVALID");
});
