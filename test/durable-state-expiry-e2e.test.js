// #217 end-to-end: two real HTTP apps ("replicas") over one clinic authority, SQLite always and PostgreSQL 16 when
// VET_PG_TEST_URL is set. Staff settle one proposal over HTTP on one replica; the other replica cannot settle it
// again, and the expiry sweep records the other proposal's expiration once. Ordering is controlled: stall() blocks
// the thread between steps for longer than the old 50 ms TTL, and expiry happens only through the harness.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server.js";
import { browserFetch } from "./helpers/app.js";
import { APPROVALS_TABLE, expiryHarness, stall, terminalsOf } from "./helpers/approvalExpiry.js";
import { ADAPTERS, DESK, twoProcesses } from "./helpers/durableAdapters.js";

async function serve(t, store, approvals) {
  const server = createApp({ dataStore: store, approvals, env: { HOST: "127.0.0.1" } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const post = (route, body) => fetch(route, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
  return { fetch, post };
}

for (const [name, factory, skip] of ADAPTERS) {
  test(`e2e (${name}): HTTP approval on two replicas settles once, and the swept proposal expires once, under controlled ordering`, { skip, timeout: 60000 }, async (t) => {
    const { first, second } = await twoProcesses(t, factory);
    const patient = await first.upsertPatient({ name: "Synthetic Hound", species: "dog", owner: { name: "Owner" } }, { source: "ui", actor: DESK });
    const h = expiryHarness();
    const stateA = h.state(first.authority), stateB = h.state(second.authority);
    const gateA = h.gate(first, stateA), gateB = h.gate(second, stateB);
    t.after(async () => { await gateA.releaseLocal(); await gateB.releaseLocal(); });
    const a = await serve(t, first, gateA), b = await serve(t, second, gateB);
    const sessionId = (await (await a.post("/api/session", {})).json()).sessionId;
    assert.equal((await (await b.post("/api/session", { sessionId })).json()).sessionId, sessionId, "replica B resumes the session");

    // The agent on replica A proposes two renames, then its turn ends (A keeps no runtime handle, as after a restart).
    const ids = [];
    for (const rename of ["Synthetic Hound One", "Synthetic Hound Two"]) {
      await new Promise((resolve) => gateA.propose(sessionId, "upsert_patient", { id: patient.id, name: rename }, "chat", undefined,
        { onRecorded: ({ id }) => { ids.push(id); resolve(); } }));
      await gateA.whenRecorded(ids.at(-1));
      stall();
    }
    await gateA.releaseLocal();
    const listed = await (await b.fetch(`/api/actions?sessionId=${sessionId}`)).json();
    assert.deepEqual(listed.map((action) => action.id).toSorted(), ids.toSorted(), "replica B lists both durable proposals");
    stall();

    // Staff approve the first on replica B; replica A cannot approve or reject it again.
    const approved = await b.post(`/api/actions/${ids[0]}/approve`, { sessionId });
    assert.equal(approved.status, 200);
    assert.deepEqual(await approved.json(), { status: "approved" });
    stall();
    assert.equal((await a.post(`/api/actions/${ids[0]}/approve`, { sessionId })).status, 404);
    assert.equal((await a.post(`/api/actions/${ids[0]}/reject`, { sessionId })).status, 404);

    // Real time has passed (several stalls), but only the harness expires the second proposal.
    assert.equal(await gateA.sweepExpired(), 0, "real time alone expires nothing");
    assert.deepEqual((await (await a.fetch(`/api/actions?sessionId=${sessionId}`)).json()).map((action) => action.id), [ids[1]]);
    await h.expirePending(stateA);
    stall();
    const swept = name === "SQLite" ? [await gateA.sweepExpired(), await gateB.sweepExpired()] : await Promise.all([gateA.sweepExpired(), gateB.sweepExpired()]);
    assert.deepEqual(swept.toSorted(), [0, 1], "one replica records the expiry");

    for (const replica of [a, b]) {
      assert.deepEqual(await (await replica.fetch(`/api/actions?sessionId=${sessionId}`)).json(), [], "nothing is left to review");
      assert.equal((await replica.post(`/api/actions/${ids[1]}/approve`, { sessionId })).status, 404, "the expired proposal cannot be approved");
    }
    assert.deepEqual(await stateB.list(APPROVALS_TABLE, { anyAge: true }), []);
    assert.equal((await first.findPatient({ id: patient.id })).name, "Synthetic Hound One", "only the approved rename applied");
    assert.deepEqual(await terminalsOf(first, ids[0]), ["approved"]);
    assert.deepEqual(await terminalsOf(second, ids[1]), ["expired"], "one terminal expiration");
  });
}
