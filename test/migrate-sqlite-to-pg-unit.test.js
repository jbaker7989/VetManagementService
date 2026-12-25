// #141 DB-08 unit tests: the K2 table registry, canonical rows, chain verifiers and CLI arguments. No PostgreSQL needed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createSqliteAuthority } from "../lib/storage/sqliteAuthority.js";
import { APPEND_ONLY_TABLES } from "../lib/storage/postgresAuthority.js";
import { AUTHORITY_TABLES, canonicalFromPg, canonicalFromSqlite, chainVerifier, registryEntry, unknownTables, MIGRATION_META_KEY, isSchemaVersionKey }
  from "../lib/storage/tables.js";
import { parseMigrateArgs } from "../scripts/migrate-sqlite-to-pg.js";
import { agentMessageHash, GENESIS_HASH } from "../lib/agentMessages.js";
import { populatedSqlite, sourceDigest } from "./helpers/migrationFixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function freshSqliteTables(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vet-141-unit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const authority = createSqliteAuthority({ directory, loadLegacy: async () => ({}), migrate: async () => {} });
  await authority.ready();
  await authority.close();
  const db = new DatabaseSync(authority.file, { readOnly: true });
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
  } finally { db.close(); }
}

test("unit: the registry lists every SQLite authority table, with key, order, append-only flag and chain", async (t) => {
  const names = AUTHORITY_TABLES.map((entry) => entry.name);
  assert.deepEqual([...names].sort(), await freshSqliteTables(t), "registry and SQLite schema must list the same tables");
  for (const entry of AUTHORITY_TABLES) {
    assert.ok(Object.isFrozen(entry), `${entry.name} is frozen`);
    assert.ok(entry.primaryKey.length > 0 && entry.order.length > 0, `${entry.name} has a primary key and copy order`);
    assert.equal(typeof entry.appendOnly, "boolean");
    assert.equal(entry.appendOnly, APPEND_ONLY_TABLES.includes(entry.name), `${entry.name} append-only flag matches the PostgreSQL adapter`);
  }
  assert.deepEqual(AUTHORITY_TABLES.filter((entry) => entry.chain).map((entry) => [entry.name, entry.chain]),
    [["audit_events", "audit"], ["agent_messages", "agent_messages"], ["controlled_substance_log", "controlled_substance_log"]]);
  // Every shipped PostgreSQL migration (001 base, 002 #140, 003 #139). #139 creates its state tables in a loop over a
  // quoted name list, so a table is present when it has its own CREATE [UNLOGGED] TABLE or appears in that list.
  const dir = path.join(ROOT, "lib/storage/migrations/pg");
  const pgSql = readdirSync(dir).filter((file) => /^\d{3}-.*\.sql$/.test(file)).sort().map((file) => readFileSync(path.join(dir, file), "utf8")).join("\n");
  for (const name of names) {
    assert.ok(new RegExp(`CREATE (UNLOGGED )?TABLE ${name} \\(`).test(pgSql) || pgSql.includes(`'${name}'`), `${name} exists in the PostgreSQL schema`);
  }
  assert.ok(names.indexOf("catalog_flags") < names.indexOf("catalog_flag_acks"), "referenced tables copy first");
  assert.equal(names.at(-1), "meta", "meta copies last");
  assert.equal(registryEntry("records").name, "records");
  assert.equal(registryEntry("nope"), null);
});

test("unit: unknown tables are named, SQLite internals are ignored", () => {
  assert.deepEqual(unknownTables(["records", "sqlite_sequence", "sqlite_stat1", "unregistered_table", "audit_events"]), ["unregistered_table"]);
  assert.deepEqual(unknownTables(AUTHORITY_TABLES.map((entry) => entry.name)), []);
});

test("unit: canonical rows are identical for the SQLite and PostgreSQL shapes of the same data", () => {
  const record = { id: "p1", name: "Synthetic", patientId: undefined, status: "open", nested: { b: 1, a: [1, 2] } };
  assert.deepEqual(
    canonicalFromSqlite(registryEntry("records"), { collection: "visits", id: "p1", position: 3, data: JSON.stringify(record) }),
    canonicalFromPg(registryEntry("records"), { collection: "visits", id: "p1", position: "3", patient_id: null, status: "open", data: { nested: { a: [1, 2], b: 1 }, status: "open", name: "Synthetic", id: "p1" } }));
  const event = { eventId: "e1", requestId: "r1", action: "patient.created", at: "2026-01-01T00:00:00Z" };
  assert.deepEqual(
    canonicalFromSqlite(registryEntry("audit_events"), { sequence: 1, event_id: "e1", request_id: "r1", action: "patient.created", fingerprint: "f", event: JSON.stringify(event) }),
    canonicalFromPg(registryEntry("audit_events"), { sequence: "1", event_id: "e1", request_id: "r1", action: "patient.created", fingerprint: "f", data: event }));
  assert.deepEqual(
    canonicalFromSqlite(registryEntry("revisions"), { seq: 2, revision_id: "r", kind: "change", collection: null, record_id: null, event_id: null, entry: '{"x":1}' }),
    canonicalFromPg(registryEntry("revisions"), { seq: "2", revision_id: "r", kind: "change", collection: null, record_id: null, event_id: null, data: { entry: { x: 1 } } }));
  assert.deepEqual(
    canonicalFromSqlite(registryEntry("catalog_flags"), { position: 4, id: "f", catalog_version: "v", patient_id: "p", visit_id: "v", medication_index: 0, cfr: "1", change: "c", confidence: "h", prescribed_by: null, created_at: "t" }),
    canonicalFromPg(registryEntry("catalog_flags"), { position: "4", id: "f", catalog_version: "v", patient_id: "p", visit_id: "v", medication_index: 0, cfr: "1", change: "c", confidence: "h", prescribed_by: null, created_at: "t" }));
  assert.notDeepEqual(
    canonicalFromPg(registryEntry("records"), { collection: "visits", id: "p1", position: "3", patient_id: "tampered", status: "open", data: record }),
    canonicalFromSqlite(registryEntry("records"), { collection: "visits", id: "p1", position: 3, data: JSON.stringify(record) }),
    "a derived column that disagrees with the document is a difference");
});

test("unit: chain verifiers accept intact logs and name the first broken row", () => {
  const audit = chainVerifier("audit");
  for (const n of [1, 2]) audit.add({ sequence: n, event_id: `e${n}`, request_id: "r", action: "a", data: { eventId: `e${n}`, requestId: "r", action: "a" } });
  assert.deepEqual(audit.result(), { ok: true, count: 2 });
  const gap = chainVerifier("audit");
  gap.add({ sequence: 1, event_id: "e1", request_id: "r", action: "a", data: { eventId: "e1", requestId: "r", action: "a" } });
  gap.add({ sequence: 3, event_id: "e3", request_id: "r", action: "a", data: { eventId: "e3", requestId: "r", action: "a" } });
  assert.deepEqual(gap.result(), { ok: false, count: 2, brokenAt: 3, reason: "sequence gap" });
  const body = chainVerifier("audit");
  body.add({ sequence: 1, event_id: "e1", request_id: "r", action: "a", data: { eventId: "other", requestId: "r", action: "a" } });
  assert.equal(body.result().reason, "event body does not match its columns");

  const message = (seq, prev) => {
    const row = { seq, message_id: `m${seq}`, conversation_id: "c", run_id: null, from_agent: "clinic", to_agent: "rx-recommendation", kind: "request",
      content: `x${seq}`, initiator: { type: "staff", id: "v" }, created_at: "t", event_id: `e${seq}`, prev_hash: prev };
    row.hash = agentMessageHash(prev, { messageId: row.message_id, conversationId: "c", runId: null, fromAgent: "clinic", toAgent: "rx-recommendation",
      kind: "request", content: row.content, initiator: row.initiator, createdAt: "t", eventId: row.event_id });
    return row;
  };
  const first = message(1, GENESIS_HASH);
  const agents = chainVerifier("agent_messages");
  const second = message(2, first.hash);
  agents.add(first); agents.add(second);
  assert.deepEqual(agents.result(), { ok: true, count: 2 });
  assert.equal(agents.lastHash, second.hash, "the verifier exposes the chain head");
  const broken = chainVerifier("agent_messages");
  broken.add({ ...first, content: "edited" });
  assert.deepEqual(broken.result(), { ok: false, count: 1, brokenAt: 1, reason: "row hash does not match its content" });
});

test("unit: meta keys owned by the tool and schema-version keys are recognised", () => {
  assert.equal(MIGRATION_META_KEY, "sqlite_migration");
  assert.equal(isSchemaVersionKey("agent_message_schema_version"), true);
  assert.equal(isSchemaVersionKey("storage_schema_version"), true);
  assert.equal(isSchemaVersionKey("clinic_id"), false);
});

test("unit: CLI arguments are validated without echoing the database URL", () => {
  const url = "postgres://app:synthetic-secret@db.internal:5432/vetscribe";
  assert.deepEqual(parseMigrateArgs(["--from", "a.sqlite", "--to", url], {}),
    { from: path.resolve("a.sqlite"), to: url, dryRun: false, schema: "vetscribe", archiveConfig: null, batchSize: 500 });
  assert.equal(parseMigrateArgs(["--from", "a.sqlite", "--dry-run"], { DATABASE_URL: url }).to, url, "DATABASE_URL is the default target");
  assert.equal(parseMigrateArgs(["--from", "a.sqlite", "--to", url, "--batch-size", "2", "--schema", "vet_x"], {}).batchSize, 2);
  for (const argv of [["--to", url], ["--from", "a.sqlite"], ["--from", "a.sqlite", "--to", url, "--bogus"], ["--from", "a.sqlite", "--to", url, "--batch-size", "0"],
    ["--from", "a.sqlite", "--to", url, "--schema", "Bad-Name"], ["--from", "a.sqlite", "--to", "mysql://x@y/z"], ["--from", "a.sqlite", "--to", url, "extra"]]) {
    assert.throws(() => parseMigrateArgs(argv, {}), (error) => error.code === "MIGRATE_USAGE" && !/synthetic-secret|db\.internal/.test(error.message), argv.join(" "));
  }
});

test("end-to-end: the CLI refuses a source with an unregistered table before touching the target, and leaves the source unchanged", async (t) => {
  const source = await populatedSqlite(t, { patients: 1, messages: 1, controlled: 1 });
  const db = new DatabaseSync(source.file);
  db.exec("CREATE TABLE unregistered_extra (id TEXT PRIMARY KEY)");
  db.close();
  const before = sourceDigest(source.file);
  const secret = "synthetic-secret-141";
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts/migrate-sqlite-to-pg.js"), "--from", source.file, "--to", `postgres://app:${secret}@127.0.0.1:1/vetscribe`],
    { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(result.status, 2, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.status, "refused");
  assert.equal(report.code, "SOURCE_UNKNOWN_TABLE");
  assert.deepEqual(report.tables, ["unregistered_extra"]);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`${secret}|Synthetic`));
  assert.equal(sourceDigest(source.file), before);
});
