import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { migratePostgres } from "../lib/storage/postgresAuthority.js";
import { createStore } from "../lib/store.js";
import { migrateSqliteToPg } from "../scripts/migrate-sqlite-to-pg.js";
import { bridgeRef, CLINIC, HOP, LEGACY, LEGACY_SHA, PG_SKIP, rolloutFixture } from "./helpers/hopRollout.js";
import { populatedSqlite } from "./helpers/migrationFixture.js";

for (const first of ["prior", "current"]) {
  test(`#342 PostgreSQL integration AC1–AC3: ${first} reader verifies first`, { skip: PG_SKIP, timeout: 90_000 }, async (t) => {
    const f = await rolloutFixture(t);
    const old = await f.start(LEGACY_SHA, { app: f.roles.legacy, reader: f.roles.oldArchive });
    await old.ask("migrate");
    await old.ask("bind", CLINIC);
    const legacy = await old.ask("append", LEGACY);
    const released = await f.ledger();
    const current = await f.start(process.env.VET_342_APP_REF);
    await current.ask("migrate");
    const expanded = await f.ledger();
    await current.ask("migrate");
    assert.deepEqual(await f.ledger(), expanded);
    assert.deepEqual(expanded.slice(0, released.length), released);
    await old.ask("ready");
    await f.assertOverlap(old, current);
    const oldArchive = await old.ask("archive", CLINIC);
    assert.deepEqual(oldArchive.map(({ record, issues }) => [record.row.hash, issues]), [[legacy.hash, []]]);

    const ref = await bridgeRef();
    const prior = await f.start(ref);
    await prior.ask("ready");
    assert.deepEqual(await prior.ask("verify"), { ok: true, count: 1 });
    assert.deepEqual(await prior.ask("rows"), await old.ask("rows"));
    await prior.ask("archive", CLINIC);
    await old.stop();
    await f.sealLogins();
    await f.activate();

    const root = await current.ask("append", HOP);
    const child = await current.ask("append", {
      ...HOP, fromAgent: "visit-summary", toAgent: "bill-draft", parentMessageId: root.messageId, depth: 2, content: "synthetic child",
    });
    const response = await current.ask("append", {
      ...HOP, fromAgent: "bill-draft", toAgent: "visit-summary", parentMessageId: child.messageId, depth: 2, kind: "response", content: "synthetic response",
    });
    const order = first === "prior" ? [prior, current] : [current, prior];
    const exported = await order[0].ask("exportArchive", CLINIC);
    for (const app of order) {
      await app.ask("ready");
      assert.deepEqual(await app.ask("verify"), { ok: true, count: 4 });
      assert.equal(await app.ask("head"), response.hash);
      const rows = await app.ask("rows");
      assert.equal(rows[0].hash, legacy.hash);
      assert.equal(Object.hasOwn(rows[0], "depth"), false);
      assert.deepEqual(rows.slice(1).map((row) => [row.depth, row.parentMessageId, row.prevHash]),
        [[1, null, legacy.hash], [2, root.messageId, root.hash], [2, child.messageId, child.hash]]);
      const archive = await app.ask("archive", CLINIC);
      assert.deepEqual(archive.map(({ record, issues, verified }) => [record.row.depth, record.row.parent_message_id, issues, verified]),
        [[null, null, [], true], [1, null, [], true], [2, root.messageId, [], true], [2, child.messageId, [], true]]);
      assert.deepEqual(await app.ask("verifyArchived", exported), { ok: true, issues: [], rows: 4 });
    }
    await assert.rejects(current.ask("append", { ...HOP, initiator: { ...HOP.initiator, clinicId: "foreign" } }));
    const wrongClinic = await f.start(ref);
    await assert.rejects(wrongClinic.ask("archive", "foreign"), { code: "ARCHIVE_CLINIC_MISMATCH" });
    const staleImage = await f.start(LEGACY_SHA);
    await assert.rejects(staleImage.ask("ready"), { code: "SCHEMA_APP_VERSION_UNSUPPORTED" });
    const rejoined = await f.start(ref);
    assert.deepEqual(await rejoined.ask("verify"), { ok: true, count: 4 });

    await f.owner.query("CREATE SCHEMA fresh");
    await migratePostgres({ pool: f.owner, schema: "fresh", appRole: f.roles.legacy, archiveReaderRole: null });
    const upgraded = await f.ledger();
    const fresh = await f.ledger("fresh");
    assert.deepEqual(fresh.map(({ version, checksum }) => ({ version, checksum })),
      upgraded.map(({ version, checksum }) => ({ version, checksum })));
    const hopFloor = "011-agent-hop-reader-floor.sql";
    const rerunReceipts = "012-agent-rerun-receipts.sql";
    assert.equal(upgraded.find(({ version }) => version === hopFloor)?.min_app_version, "1.1.0", "activation raises the hop reader floor");
    assert.equal(fresh.find(({ version }) => version === hopFloor)?.min_app_version, "1.0.0", "fresh schema starts at the legacy hop reader floor");
    assert.equal(upgraded.find(({ version }) => version === rerunReceipts)?.min_app_version, "1.0.0", "activation preserves the receipt migration floor");
    assert.equal(fresh.find(({ version }) => version === rerunReceipts)?.min_app_version, "1.0.0", "fresh schema preserves the receipt migration floor");
  });
}

test("#342 PostgreSQL integration AC1/AC3: importing existing SQLite hops obeys the same reader floor", { skip: PG_SKIP, timeout: 60_000 }, async (t) => {
  const f = await rolloutFixture(t);
  const current = await f.start();
  await current.ask("migrate");
  const source = await populatedSqlite(t, { messages: 0, clinicId: CLINIC });
  const store = createStore({
    patientsPath: path.join(source.directory, "patients.json"), visitsPath: path.join(source.directory, "visits.json"),
  });
  let hop;
  try { hop = await store.appendAgentMessage(HOP, { actor: HOP.initiator }); }
  finally { await store.close(); }
  const copy = () => migrateSqliteToPg({ from: source.file, pool: f.owner });
  assert.deepEqual(await copy(), { ok: false, status: "refused", code: "AGENT_HOP_ROLLOUT_PENDING" });
  assert.deepEqual(await current.ask("verify"), { ok: true, count: 0 });
  await current.ask("bind", CLINIC);
  await current.ask("archive", CLINIC);
  await f.sealLogins();
  await f.activate();
  assert.equal((await copy()).ok, true);
  assert.deepEqual(await current.ask("verify"), { ok: true, count: 1 });
  assert.equal(await current.ask("head"), hop.hash);
});
