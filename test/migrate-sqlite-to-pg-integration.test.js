// #141 DB-08 integration tests: SQLite authority -> migration tool -> PostgreSQL contract schema (app role).
// Needs VET_PG_TEST_URL (a throwaway PostgreSQL 16); skipped clearly without it.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { createStore } from "../lib/store.js";
import { migrateSqliteToPg } from "../scripts/migrate-sqlite-to-pg.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";
import { CLINIC, populatedSqlite, readAll, sourceDigest, superPool, tamper, targetSnapshot } from "./helpers/migrationFixture.js";
import { TEST_CLINIC_LOCATION } from "./helpers/app.js";

const VALUE_FREE = /Synthetic|Owner|buprenorphine|AN1234563|clinic-synthetic/;

async function setup(t, options) {
  const source = await populatedSqlite(t, options);
  const target = await postgresFactory(t);
  const run = (extra = {}) => migrateSqliteToPg({ from: source.file, pool: target.pool, schema: target.authority.schema, ...extra });
  return { source, target, run };
}

const pgStore = (target) => {
  const authority = target.make();
  return { authority, store: createStore({ patientsPath: path.join(target.directory, "patients.json"), visitsPath: path.join(target.directory, "visits.json"), authority, clinicLocation: TEST_CLINIC_LOCATION }) };
};

if (process.env.VET_PG_TEST_URL) {
  test("integration: a populated SQLite store round-trips; the PostgreSQL authority reads identical data and keeps its chains going", async (t) => {
    const { source, target, run } = await setup(t);
    const before = sourceDigest(source.file);
    const report = await run({ batchSize: 2 });
    assert.equal(report.ok, true, JSON.stringify(report.problems));
    assert.equal(report.status, "migrated");
    assert.deepEqual(report.problems, []);
    assert.equal(report.clinicBinding, "match");
    assert.deepEqual(report.chains, { audit_events: "ok", agent_messages: "ok", controlled_substance_log: "ok", chain_heads: "ok" });
    for (const row of report.tables) {
      assert.equal(row.count, "match", row.table);
      assert.equal(row.checksum, "match", row.table);
      assert.equal(row.targetRows, row.sourceRows, row.table);
    }
    assert.ok(report.tables.find((row) => row.table === "audit_events").copied > 5);
    assert.doesNotMatch(JSON.stringify(report), VALUE_FREE, "the report carries no values");
    assert.equal(sourceDigest(source.file), before, "the source file is never written");

    const { store, authority } = pgStore(target);
    const migrated = await readAll(store, authority);
    assert.deepEqual(migrated, source.snapshot, "every port read returns the same data on PostgreSQL");

    // The chains and sequences continue on the target.
    await store.mutatePatient({ name: "Synthetic after cutover", species: "cat" }, { requestId: "after-cutover" });
    await store.appendAgentMessage({ conversationId: "conv-after", fromAgent: "clinic", toAgent: "rx-recommendation", kind: "request", content: "after",
      initiator: { type: "staff", id: "vet-1", role: "veterinarian", clinicId: null } }, { actor: { type: "system", id: "fixture", role: "service", clinicId: null } });
    const events = await store.listAuditEvents({ limit: 10000 });
    assert.deepEqual(events.map((event) => event.sequence), events.map((_, index) => index + 1), "audit sequences stay contiguous");
    assert.equal((await store.verifyAgentMessages()).ok, true);
    assert.equal((await store.verifyAgentMessages()).count, source.snapshot.agentMessages.length + 1);
  });

  test("integration: a re-run is idempotent: it verifies and copies nothing", async (t) => {
    const { target, run } = await setup(t, { patients: 2, messages: 2, controlled: 1 });
    assert.equal((await run()).ok, true);
    const snapshot = await targetSnapshot(target.pool);
    const again = await run();
    assert.equal(again.ok, true, JSON.stringify(again.problems));
    assert.equal(again.status, "verified");
    assert.ok(again.tables.every((row) => row.copied === 0), "nothing is copied twice");
    assert.deepEqual(await targetSnapshot(target.pool), snapshot);
  });

  test("integration: a tampered target row fails verification with a value-free report naming the table and check", async (t) => {
    const { target, run } = await setup(t, { patients: 2, messages: 3, controlled: 2 });
    assert.equal((await run()).ok, true);
    await target.pool.query("UPDATE records SET data = jsonb_set(data, '{name}', '\"Edited\"') WHERE collection = 'patients' AND position = 1");
    let report = await run();
    assert.equal(report.ok, false);
    assert.equal(report.status, "failed");
    assert.deepEqual(report.problems, [{ table: "records", check: "checksum" }]);
    assert.doesNotMatch(JSON.stringify(report), /Edited|Synthetic/);

    const admin = superPool(t, target.authority.schema);
    await tamper(admin, "UPDATE agent_messages SET content = 'edited' WHERE seq = 2");
    report = await run();
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.table === "agent_messages" && problem.check === "checksum"));
    assert.ok(report.problems.some((problem) => problem.table === "agent_messages" && problem.check === "chain"));
    assert.equal(report.chains.agent_messages, "broken");

    await tamper(admin, "DELETE FROM controlled_substance_log WHERE seq = 2");
    report = await run();
    assert.ok(report.problems.some((problem) => problem.table === "controlled_substance_log" && problem.check === "count"));
    assert.equal(report.chains.chain_heads, "mismatch", "the chain head no longer matches the last row");
  });

  test("integration: an interrupted run resumes after verifying the rows already copied", async (t) => {
    const { source, target, run } = await setup(t, { patients: 4, messages: 4, controlled: 3 });
    let batches = 0;
    await assert.rejects(run({ batchSize: 2, afterBatch: () => { if (++batches === 4) throw new Error("synthetic crash"); } }), /synthetic crash/);
    const partial = await targetSnapshot(target.pool);
    assert.ok(Object.values(partial.counts).some((count) => count > 0), "some rows were committed before the crash");
    const resumed = await run({ batchSize: 2 });
    assert.equal(resumed.ok, true, JSON.stringify(resumed.problems));
    assert.equal(resumed.status, "migrated");
    const { store, authority } = pgStore(target);
    assert.deepEqual(await readAll(store, authority), source.snapshot);
  });

  test("integration: a resumed run refuses to continue when an already-copied row changed", async (t) => {
    const { target, run } = await setup(t, { patients: 4, messages: 1, controlled: 1 });
    let batches = 0;
    await assert.rejects(run({ batchSize: 2, afterBatch: () => { if (++batches === 3) throw new Error("synthetic crash"); } }), /synthetic crash/);
    const copied = Number((await target.pool.query("SELECT count(*) AS n FROM audit_events")).rows[0].n);
    assert.ok(copied > 0);
    await tamper(superPool(t, target.authority.schema), "UPDATE audit_events SET fingerprint = 'edited' WHERE sequence = 1");
    const resumed = await run({ batchSize: 2 });
    assert.equal(resumed.ok, false);
    assert.deepEqual(resumed.problems, [{ table: "audit_events", check: "resume" }]);
    assert.equal(Number((await target.pool.query("SELECT count(*) AS n FROM audit_events")).rows[0].n), copied, "nothing more is copied");
  });

  test("integration: a dry run reports the plan and writes nothing to the target", async (t) => {
    const { source, target, run } = await setup(t, { patients: 2, messages: 2, controlled: 1 });
    const before = await targetSnapshot(target.pool);
    const report = await run({ dryRun: true });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal(report.status, "dry_run");
    assert.equal(report.tables.find((row) => row.table === "records").toCopy, source.snapshot.patients.length + source.snapshot.visits.length);
    assert.deepEqual(await targetSnapshot(target.pool), before, "no table, meta key or chain head changed");
  });

  test("integration: refusals: another clinic, a non-empty target, an older target schema and an unknown source table", async (t) => {
    const { source, target, run } = await setup(t, { patients: 1, messages: 1, controlled: 1 });
    await target.authority.write(async (tx) => tx.setMeta("clinic_id", "other-clinic"));
    let report = await run();
    assert.deepEqual([report.status, report.code], ["refused", "TARGET_OTHER_CLINIC"]);

    const second = await setup(t, { patients: 1, messages: 1, controlled: 1 });
    await second.target.authority.write(async (tx) => tx.putLease({ kind: "k", key: "x", owner: "o", fence: 1, expiresAt: 1, state: "held" }));
    report = await second.run();
    assert.deepEqual([report.status, report.code], ["refused", "TARGET_NOT_EMPTY"]);

    const third = await setup(t, { patients: 1, messages: 1, controlled: 1 });
    const db = new DatabaseSync(third.source.file);
    db.prepare("UPDATE meta SET value = '2' WHERE key = 'agent_message_schema_version'").run();
    db.close();
    report = await third.run();
    assert.deepEqual([report.status, report.code], ["refused", "TARGET_SCHEMA_OLDER"]);

    const fourth = await setup(t, { patients: 1, messages: 1, controlled: 1 });
    await superPool(t, fourth.target.authority.schema).query("DELETE FROM schema_migrations");
    report = await fourth.run();
    assert.deepEqual([report.status, report.code], ["refused", "TARGET_SCHEMA_OLDER"]);

    const fifth = await setup(t, { patients: 1, messages: 1, controlled: 1 });
    const extra = new DatabaseSync(fifth.source.file);
    extra.exec("CREATE TABLE unregistered_table (id TEXT PRIMARY KEY)");
    extra.close();
    report = await fifth.run();
    assert.deepEqual([report.status, report.code, report.tables], ["refused", "SOURCE_UNKNOWN_TABLE", ["unregistered_table"]]);
    for (const each of [target, second.target, third.target, fifth.target]) {
      assert.equal(Number((await each.pool.query("SELECT count(*) AS n FROM records")).rows[0].n), 0, "a refusal copies nothing");
    }
    assert.ok(source.file);
  });

  test("integration: the clinic binding must match, and an archive verify failure fails the migration", async (t) => {
    const { target, run } = await setup(t, { patients: 1, messages: 1, controlled: 1 });
    let calls = 0;
    const report = await run({ verifyArchive: async ({ lastSequence, clinicId }) => { calls++; assert.ok(lastSequence > 0); assert.equal(clinicId, CLINIC); return { ok: false, lastSequence: 1 }; } });
    assert.equal(calls, 1);
    assert.equal(report.ok, false);
    assert.equal(report.archive, "failed");
    assert.deepEqual(report.problems, [{ table: "archive", check: "verify" }]);
    const ahead = await run({ verifyArchive: async () => ({ ok: true, lastSequence: 10 ** 6 }) });
    assert.deepEqual(ahead.problems, [{ table: "archive", check: "ahead_of_target" }], "an archive with events the target lacks fails");
    const passing = await run({ verifyArchive: async () => ({ ok: true, lastSequence: 1 }) });
    assert.equal(passing.ok, true);
    assert.equal(passing.archive, "ok");
    assert.equal((await run()).archive, "skipped");
    assert.ok(target);
  });
} else test("DB-08 migration integration skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
