import assert from "node:assert/strict";
import test from "node:test";
import { databaseCheckpoints, openCheckpoint } from "../lib/archive/checkpoint.js";
import { createDurableState } from "../lib/durableState.js";
import { createPendingStore } from "../lib/pendingStore.js";
import { createDatabaseRoster } from "../lib/rosterStore.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";
import { ADAPTERS } from "./helpers/durableAdapters.js";

test("AC2 unit: the inventory identifies unreviewed Map and Set allocations in persistent scopes", async () => {
  const { findUnreviewedCollections } = await import("./helpers/storageInventory.js");
  const source = `
    // const ignored = new Map();
    const local = () => new Map();
    export let hidden = Object.freeze(
      new /* still a collection */ Map([])
    );
    export const root = { queue: new Set() };
    function createApp() {
      const cache = new Map();
      function request() { const temporary = new Set(); }
    }
  `;
  assert.deepEqual(findUnreviewedCollections("server.js", source, {
    "server.js:createApp:cache:Map": "A reviewed transient cache for the test.",
  }).map(({ name }) => name), ["hidden", "root.queue"]);
});

test("AC2 unit: lib and server module state matches the reviewed Map and Set inventory", async () => {
  const { reviewRepositoryCollections } = await import("./helpers/storageInventory.js");
  assert.deepEqual(await reviewRepositoryCollections(), []);
});

for (const [name, factory, skip] of ADAPTERS) {
  test(`AC2 integration (${name}): inventory survives reopening the authority, with a database-owned archive lock`, { skip }, async (t) => {
    const { STATE_ROWS } = await import("./helpers/storageInventory.js");
    const { authority, make } = await factory(t);
    const state = createDurableState({ authority });
    const sessionId = await createSessionRegistry({ idleMs: 600_000, state }).issue("staff:fixture");
    const pending = createPendingStore({ state });
    const uploadId = await pending.add(sessionId, { tag: "structured upload" });
    const approvalId = await createPendingStore({ state, table: "pending_approvals" }).add(sessionId, { tag: "staff review" });
    const rows = [
      [STATE_ROWS.oidcStates, "login", { sealed: "synthetic" }],
      [STATE_ROWS.staffSessions, "staff", { subject: "oidc|fixture" }],
      [STATE_ROWS.proposalOutcomes, "proposal", { status: "approved" }],
    ];
    for (const [table, id, data] of rows) await state.put(table, { id, data, ttlMs: 600_000 });
    assert.equal((await state.hit("upload:staff", 600_000)).count, 1);

    const roster = await createDatabaseRoster({ authority }).create({ name: "Dr. Fixture", specialty: "Dentistry" },
      { actor: { type: "staff", id: "fixture-admin", role: "admin", clinicId: null } });
    const flag = {
      id: "flag-fixture", catalogVersion: "fixture", patientId: "patient-fixture", visitId: "visit-fixture",
      medicationIndex: 0, cfr: "21 CFR 520.304", change: "withdrawn", confidence: "confirmed", prescribedBy: null,
      createdAt: "2026-12-01T12:00:00.000Z",
    };
    const lease = { kind: "schedule", key: "snapshot", owner: "replica", fence: 1, expiresAt: Date.now() + 600_000, state: "held" };
    await authority.write(async (tx) => {
      await tx.insertCatalogFlag(flag);
      await tx.insertCatalogFlagAck({ flagId: flag.id, actorId: "fixture-admin", createdAt: flag.createdAt });
      await tx.putLease(lease);
    });
    await authority.close();

    const reopened = make();
    t.after(() => reopened.close());
    const reopenedState = createDurableState({ authority: reopened });
    for (const [table, id, data] of rows) assert.deepEqual((await reopenedState.get(table, id))?.data, data, table);
    assert.equal(await createSessionRegistry({ idleMs: 600_000, state: reopenedState }).has(sessionId, "staff:fixture"), true);
    assert.equal((await createPendingStore({ state: reopenedState }).get(uploadId))?.item.tag, "structured upload");
    assert.equal((await createPendingStore({ state: reopenedState, table: "pending_approvals" }).get(approvalId))?.item.tag, "staff review");
    assert.equal((await reopenedState.hit("upload:staff", 600_000)).count, 2);
    assert.ok((await createDatabaseRoster({ authority: reopened }).list()).some(({ id }) => id === roster.id));
    await reopened.read(async (tx) => {
      assert.deepEqual(await tx.listCatalogFlags(), [flag]);
      assert.equal(await tx.hasCatalogFlagAck(flag.id, "fixture-admin"), true);
      assert.deepEqual(await tx.getLease(lease.kind, lease.key), lease);
    });

    const archive = databaseCheckpoints(reopened);
    const holder = await openCheckpoint(archive, { clinicId: "north" });
    const competitor = make();
    t.after(() => competitor.close());
    try {
      await holder.commit({ ...holder.state, lastSequence: 12 });
      await assert.rejects(openCheckpoint(databaseCheckpoints(competitor), { clinicId: "north" }), { code: "ARCHIVE_LOCKED" });
    } finally {
      await holder.release();
    }
    const next = await openCheckpoint(databaseCheckpoints(competitor), { clinicId: "north" });
    try {
      assert.equal(next.state.lastSequence, 12);
    } finally {
      await next.release();
    }
  });
}
