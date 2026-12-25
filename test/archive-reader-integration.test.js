// #142 DB-09 INTEGRATION on PostgreSQL 16: real migrator, app and archive-reader LOGIN roles. The reader can SELECT
// only the allowlist; neither the app nor the reader can change or remove a retained or audit row; the reader source
// reads the exact retained rows through the authority read port, verifies its own grants, schema and clinic binding,
// and fails closed with value-free codes. Migration replay re-asserts the grants. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readerFixture, PG_SKIP, SCHEMA } from "./helpers/archiveReaderPg.js";
import { openArchiveReaderSource } from "../lib/archive/archiveReader.js";
import { createAuthorityRetainedSource } from "../lib/archive/authorityRetainedSource.js";
import { ARCHIVE_READER_TABLES, RETAINED_TABLES, RETAINED_GENESIS_HASH } from "../lib/storage/retainedTables.js";
import { APPEND_ONLY_TABLES, migratePostgres } from "../lib/storage/postgresAuthority.js";
import { verifyAgentMessageChain } from "../lib/agentMessages.js";
import { controlledLogHash } from "../lib/controlledSubstances.js";
import { validatePolicy } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { runRetainedArchiveCycle } from "../lib/archive/retained.js";
import { verifyArchive } from "../lib/archive/verify.js";
import { createAlertSink } from "../lib/archive/alerts.js";
import { databaseCheckpoints } from "../lib/archive/checkpoint.js";
import { createMemoryArchive } from "./helpers/memoryArchive.js";

const denied = (error) => error?.code === "42501";
const refusedWith = (code) => (error) => {
  assert.equal(error.name, "ArchiveError");
  assert.equal(error.code, code);
  assert.ok(!/postgres:\/\/|pw[0-9a-f]{8}|Synthetic|AN1234563/.test(`${error.message} ${error.stack}`), "value-free error");
  return true;
};
const open = (f, overrides = {}) => openArchiveReaderSource({ pool: f.pool(overrides.role ?? "reader"), schema: overrides.schema ?? SCHEMA, clinicId: overrides.clinicId ?? f.clinicId });

test("db09-integration: the reader role can SELECT only the allowlist, and no role can change or remove retained or audit rows", { skip: PG_SKIP, timeout: 60000 }, async (t) => {
  const f = await readerFixture(t);
  await f.seed();
  const before = await f.retainedDigest();
  assert.equal(before.agent.length, 3);
  assert.equal(before.controlled.length, 2);
  assert.ok(before.audit.length >= 3);
  const reader = f.pool("reader", 1);
  const app = f.pool("app", 1);
  assert.equal((await reader.query("SELECT current_user AS u")).rows[0].u, f.roles.reader);

  for (const { table } of ARCHIVE_READER_TABLES) await reader.query(`SELECT count(*) FROM ${SCHEMA}.${table}`);
  for (const table of ["records", "revisions", "requests", "leases", "staff_sessions", "oidc_states", "chat_sessions", "snapshots", "archive_checkpoints", "alerts", "chain_heads", "agent_conversations", "catalog_flags"]) {
    await assert.rejects(reader.query(`SELECT 1 FROM ${SCHEMA}.${table} LIMIT 1`), denied, `reader must not read ${table}`);
  }
  await assert.rejects(reader.query(`CREATE TABLE ${SCHEMA}.reader_owned (id text)`), denied);
  await assert.rejects(reader.query(`INSERT INTO ${SCHEMA}.meta (key, value) VALUES ('x', 'y')`), denied);
  await assert.rejects(reader.query(`INSERT INTO ${SCHEMA}.agent_messages SELECT * FROM ${SCHEMA}.agent_messages LIMIT 0`), denied);
  await assert.rejects(reader.query(`GRANT SELECT ON ${SCHEMA}.records TO ${f.roles.reader}`), denied);

  // Retained and audit rows: UPDATE, DELETE and TRUNCATE are denied by grant to the app and reader roles (42501), and
  // the schema owner is stopped by the append-only trigger.
  for (const table of [...RETAINED_TABLES.map((e) => e.table), "audit_events"]) {
    const column = { agent_messages: "content", controlled_substance_log: "units", audit_events: "action" }[table];
    for (const sql of [`UPDATE ${SCHEMA}.${table} SET ${column} = ${column}`, `DELETE FROM ${SCHEMA}.${table}`, `TRUNCATE ${SCHEMA}.${table} CASCADE`]) {
      await assert.rejects(reader.query(sql), denied, `reader: ${sql}`);
      await assert.rejects(app.query(sql), denied, `app: ${sql}`);
      await assert.rejects(f.migrator.query(sql), /append-only/, `owner: ${sql}`);
    }
  }
  assert.ok(APPEND_ONLY_TABLES.includes("audit_events"));
  assert.deepEqual(await f.retainedDigest(), before, "retained rows and chain hashes unchanged");
});

test("db09-integration: the reader source reads the exact retained rows through the read port and the chains verify", { skip: PG_SKIP, timeout: 60000 }, async (t) => {
  const f = await readerFixture(t);
  const store = await f.seed();
  const source = open(f);
  t.after(() => source.close());
  const tables = await source.tables();
  assert.deepEqual(tables.map(({ table, archiveClass, minYears, present, rowCount, lastSequence }) => [table, archiveClass, minYears, present, rowCount, lastSequence]),
    [["agent_messages", "agent-messages", 5, true, 3, 3], ["controlled_substance_log", "controlled-substances", 5, true, 2, 2]]);
  // Identical to what the app-role source returns (same representation, so archived hashes are the same).
  const appSource = createAuthorityRetainedSource({ authority: f.appAuthority() });
  for (const { table } of RETAINED_TABLES) assert.deepEqual(await source.listRows(table), await appSource.listRows(table));

  const messages = await source.listRows("agent_messages");
  assert.deepEqual(messages.map((m) => m.message_id), (await store.listAgentMessages()).map((m) => m.messageId));
  const chain = verifyAgentMessageChain(messages.map((m) => ({ seq: m.seq, messageId: m.message_id, conversationId: m.conversation_id, runId: m.run_id,
    fromAgent: m.from_agent, toAgent: m.to_agent, kind: m.kind, content: m.content, initiator: JSON.parse(m.initiator), createdAt: m.created_at,
    eventId: m.event_id, prevHash: m.prev_hash, hash: m.hash })));
  assert.deepEqual(chain, { ok: true, count: 3 });
  const controlled = await source.listRows("controlled_substance_log");
  let prev = RETAINED_GENESIS_HASH;
  for (const row of controlled) { assert.equal(row.prev_hash, prev); assert.equal(controlledLogHash(prev, row), row.hash); prev = row.hash; }
  assert.deepEqual(await source.listRows("agent_messages", { afterSeq: 2, limit: 5 }).then((r) => r.map((m) => m.seq)), [3]);
  await assert.rejects(source.listRows("records"), /Not a retained table/);
  await assert.rejects(source.listRows("agent_messages; DROP TABLE meta"), /Not a retained table/);
  await assert.rejects(source.listRows("agent_messages", { afterSeq: -1 }), /Invalid retained row query/);

  // Concurrent readers see the same committed state.
  const other = open(f);
  t.after(() => other.close());
  const [a, b] = await Promise.all([source.tables(), other.tables()]);
  assert.deepEqual(a, b);
});

test("db09-integration: the retained archive cycle exports through the reader identity and verifies", { skip: PG_SKIP, timeout: 60000 }, async (t) => {
  const f = await readerFixture(t);
  const store = await f.seed({ messages: 3, controlled: 5 });
  const policy = validatePolicy({
    policyFormat: 1, policyVersion: "synthetic-142", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      "agent-messages": { bucket: "t-agent", retention: { mode: "COMPLIANCE", days: 1827 } },
      "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: 1827 } },
    },
    classification: ["storage", "patient", "agent", "clinic", "system", "visit"].map((prefix) => ({ match: `${prefix}.*`, class: "clinical" })),
    batching: { maxEvents: 2, maxBytes: 65536 },
    delivery: { maxAttempts: 1, baseDelayMs: 1, maxBatchesPerRun: 100, alertAfterMs: 3600000 },
    holds: { enabled: false, requiredApprovals: 2 }, disposition: { enabled: false, requiredApprovals: 2 },
  });
  const kit = createMemoryArchive(policy);
  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  const authority = store.backups.authority;
  const source = open(f);
  t.after(() => source.close());
  const before = await f.retainedDigest();
  const result = await runRetainedArchiveCycle({ store, source, policy, clinicId: "north", writer: kit.writer, checkpointDir: databaseCheckpoints(authority),
    signer: createSigner({ privateKeyPem, keyId: "synthetic-142" }), alerts: createAlertSink({ authority }), nodeEnv: "test" });
  assert.equal(result.status, "ok", JSON.stringify(result));
  assert.deepEqual([result.classes["agent-messages"].archivedEvents, result.classes["controlled-substances"].archivedEvents], [3, 5]);
  const report = await verifyArchive({ operator: kit.operator, policy, publicKeyPem, clinicId: "north" });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.deepEqual([report.retained["agent-messages"].rowCount, report.retained["controlled-substances"].rowCount], [3, 5]);
  assert.deepEqual(await f.retainedDigest(), before);
});

test("db09-integration: missing, revoked and drifted grants, a privileged identity, the wrong clinic or schema all fail closed; replay heals", { skip: PG_SKIP, timeout: 90000 }, async (t) => {
  const f = await readerFixture(t);
  await f.seed();
  // Revoked grant on a retained table.
  await f.migrator.query(`REVOKE SELECT ON ${SCHEMA}.controlled_substance_log FROM ${f.roles.reader}`);
  await assert.rejects(open(f).tables(), refusedWith("ARCHIVE_READER_GRANT_MISSING"));
  await f.runMigrate();
  assert.equal((await open(f).tables()).length, 2, "migration replay restores the grant");

  // Grant drift: an extra SELECT on an unrelated table, and an extra write grant.
  await f.migrator.query(`GRANT SELECT ON ${SCHEMA}.staff_sessions TO ${f.roles.reader}`);
  await assert.rejects(open(f).tables(), refusedWith("ARCHIVE_READER_GRANT_DRIFT"));
  await f.runMigrate();
  await f.migrator.query(`GRANT INSERT ON ${SCHEMA}.alerts TO ${f.roles.reader}`);
  await assert.rejects(open(f).tables(), refusedWith("ARCHIVE_READER_PRIVILEGED"));
  await f.runMigrate();
  await open(f).tables();

  // The app role (read/write) and the schema owner are refused as reader identities.
  await assert.rejects(open(f, { role: "app" }).tables(), refusedWith("ARCHIVE_READER_PRIVILEGED"));
  await assert.rejects(open(f, { role: "migrator" }).tables(), refusedWith("ARCHIVE_READER_PRIVILEGED"));
  // Membership in the app role is privilege too.
  await f.admin.query(`GRANT ${f.roles.app} TO ${f.roles.reader} WITH INHERIT TRUE`);
  await assert.rejects(open(f).tables(), refusedWith("ARCHIVE_READER_PRIVILEGED"));
  await f.admin.query(`REVOKE ${f.roles.app} FROM ${f.roles.reader}`);

  // Tenant scope: wrong clinic binding; a schema that does not exist; another clinic's schema without a grant.
  await assert.rejects(open(f, { clinicId: "south" }).tables(), refusedWith("ARCHIVE_CLINIC_MISMATCH"));
  await assert.rejects(open(f, { schema: "vetscribe_missing" }).tables(), refusedWith("ARCHIVE_READER_SCHEMA_DRIFT"));
  await f.admin.query(`CREATE SCHEMA vetscribe_south AUTHORIZATION ${f.roles.migrator}`);
  await migratePostgres({ pool: f.migrator, schema: "vetscribe_south", appRole: f.roles.app, archiveReaderRole: null });
  const south = f.pool("reader", 1);
  await assert.rejects(south.query("SELECT 1 FROM vetscribe_south.agent_messages"), denied);
  await assert.rejects(open(f, { schema: "vetscribe_south" }).tables(), refusedWith("ARCHIVE_READER_GRANT_MISSING"));

  // A query failure after a good preflight is ARCHIVE_SOURCE_UNAVAILABLE, with no values.
  const source = open(f);
  await source.tables();
  await f.migrator.query(`REVOKE SELECT ON ${SCHEMA}.agent_messages FROM ${f.roles.reader}`);
  await assert.rejects(source.listRows("agent_messages"), refusedWith("ARCHIVE_SOURCE_UNAVAILABLE"));
  await source.close();
  await f.runMigrate();

  // Table drift: an allowlisted column disappears (owner-only DDL) and the reader refuses before reading.
  await f.migrator.query(`ALTER TABLE ${SCHEMA}.controlled_substance_log DROP COLUMN fda_reference`);
  await assert.rejects(open(f).tables(), refusedWith("ARCHIVE_READER_SCHEMA_DRIFT"));
});

test("db09-integration: no rows, an unbound clinic, migration replay, and grant runner refusals", { skip: PG_SKIP, timeout: 60000 }, async (t) => {
  const f = await readerFixture(t);
  // Not yet bound to a clinic: refused (the reader never exports rows it cannot attribute).
  await assert.rejects(open(f).tables(), refusedWith("ARCHIVE_CLINIC_MISMATCH"));
  await f.seed({ messages: 0, controlled: 0 });
  const source = open(f);
  t.after(() => source.close());
  assert.deepEqual((await source.tables()).map((e) => [e.rowCount, e.lastSequence]), [[0, 0], [0, 0]]);
  assert.deepEqual(await source.listRows("agent_messages"), []);

  // Replay is idempotent and keeps exactly the allowlisted SELECT grants.
  await f.runMigrate();
  await f.runMigrate();
  const grants = (await f.admin.query(`SELECT table_name, privilege_type FROM information_schema.role_table_grants
    WHERE grantee = $1 AND table_schema = $2 ORDER BY table_name, privilege_type`, [f.roles.reader, SCHEMA])).rows;
  assert.deepEqual(grants, ARCHIVE_READER_TABLES.map(({ table }) => ({ table_name: table, privilege_type: "SELECT" })).sort((a, b) => a.table_name.localeCompare(b.table_name)));
  assert.equal((await source.tables()).length, 2, "ready() still verifies migration checksums as the reader after replays");

  // The runner refuses a reader that is the app role or the migrating role, an explicit role that does not exist, and
  // an injection-shaped name; each refusal rolls the whole migration transaction back.
  await assert.rejects(f.runMigrate({ archiveReaderRole: f.roles.app }), /archive reader role/);
  await assert.rejects(f.runMigrate({ archiveReaderRole: f.roles.migrator }), /archive reader role/);
  await assert.rejects(f.runMigrate({ archiveReaderRole: "rdr_does_not_exist_142" }), /archive reader role/);
  await assert.rejects(f.runMigrate({ archiveReaderRole: 'x"; DROP SCHEMA vetscribe CASCADE; --' }), /Invalid PostgreSQL identifier/);
  assert.equal((await f.admin.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.meta`)).rows[0].n > 0, true);
  // The default role is skipped when it does not exist in the cluster, so existing deployments keep migrating.
  const exists = (await f.admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'vetscribe_archive_reader'")).rows.length > 0;
  if (!exists) await migratePostgres({ pool: f.migrator, schema: SCHEMA, appRole: f.roles.app });
});
