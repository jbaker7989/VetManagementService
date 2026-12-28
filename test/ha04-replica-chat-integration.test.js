// #180 HA-04 integration: two real authority clients on ONE clinic authority (a SQLite file, and a PostgreSQL 16 schema
// with VET_PG_TEST_URL) contend for a session's turn lease and recover it across fenced turn and transcript operations;
// and two apps over one SQLite authority answer busy, then rebuild a conversation from the durable transcript with the
// recovery notice and audit event (AC1-AC3). Synthetic data only; the model is a deterministic fake session.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createTurnLeases } from "../lib/turnLeases.js";
import { RECOVERY_NOTICE, SESSION_RECOVERED, TRANSCRIPT_TABLE, createTranscripts } from "../lib/chatTranscripts.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TTL = 300;

// SQLite is one host by design: two connections in ONE process block each other synchronously when their async writes
// interleave (see the #179 integration test), so the in-process "replicas" share the clinic file's one connection.
// Each app still has its own turn handles, model sessions and hosted-turn map. Two independent clients contend on
// PostgreSQL below.
async function sqliteClients(t) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  return { a: temp.store.authority, b: temp.store.authority, temp, other: temp.store };
}
async function postgresClients(t) {
  const f = await postgresFactory(t);
  return { a: f.authority, b: f.make(), f };
}

async function exercise({ a, b }) {
  const stateA = createDurableState({ authority: a });
  await stateA.put("chat_sessions", { id: "sess-ha04", owner: "browser", data: {}, ttlMs: 60_000 });
  const leasesA = createTurnLeases({ authority: a, ttlMs: TTL });
  const leasesB = createTurnLeases({ authority: b, ttlMs: TTL });

  // AC1.2: the lease is only granted to the session's owner, on any replica.
  await assert.rejects(leasesB.acquire("chat", "sess-ha04", { owner: "staff:north:intruder" }), { code: "SESSION_UNAVAILABLE" });
  // AC1.1: two replicas contend in parallel; exactly one wins.
  const contenders = await Promise.all([leasesA.acquire("chat", "sess-ha04", { owner: "browser" }), leasesB.acquire("chat", "sess-ha04", { owner: "browser" })]);
  const winners = contenders.filter(Boolean);
  assert.equal(winners.length, 1, "one replica holds the turn");
  const holder = winners[0];
  const [holderAuthority, otherLeases, otherAuthority] = contenders[0] ? [a, leasesB, b] : [b, leasesA, a];
  // Renewals keep it live past its TTL.
  await sleep(TTL + 150);
  assert.equal(holder.lost, false);
  assert.equal(await otherLeases.acquire("chat", "sess-ha04", { owner: "browser" }), null, "still busy after one TTL: renewed");

  // AC1.3: transcript writes are fenced by the turn lease.
  const holderTranscripts = createTranscripts({ authority: holderAuthority, retentionMs: 60_000 });
  const otherTranscripts = createTranscripts({ authority: otherAuthority, retentionMs: 60_000 });
  const turn = await holderTranscripts.beginTurn(holder, { context: "chat", sessionId: "sess-ha04", owner: "browser", chars: 37 });
  assert.equal(turn, 1);
  await holderTranscripts.endTurn(holder, { context: "chat", sessionId: "sess-ha04", owner: "browser", turn, outcome: "done", tools: ["find_patient"] });

  // The holder stalls (renewals stop) and its lease expires; the other replica takes it over.
  holder.stopRenewing();
  await sleep(TTL + 100);
  const taker = await otherLeases.acquire("chat", "sess-ha04", { owner: "browser" });
  assert.ok(taker, "an expired turn lease is recovered by another replica");
  assert.ok(taker.lease.fence > holder.lease.fence);
  await assert.rejects(holderTranscripts.endTurn(holder, { context: "chat", sessionId: "sess-ha04", owner: "browser", turn, outcome: "done", tools: [] }),
    { code: "LEASE_FENCED" }, "the stale holder cannot write");
  assert.equal(await holder.release(), false, "its late release changes nothing");
  assert.equal(await otherLeases.acquire("chat", "sess-ha04", { owner: "browser" }), null, "the taker still holds it");

  // AC3.2: reads are owner scoped; AC2.4: only typed entries are stored.
  const read = await otherTranscripts.read({ context: "chat", sessionId: "sess-ha04", owner: "browser" });
  assert.deepEqual(read.entries, [{ kind: "staff", turn: 1, chars: 37 }, { kind: "assistant", turn: 1, outcome: "done", tools: ["find_patient"] }]);
  assert.equal(await otherTranscripts.read({ context: "chat", sessionId: "sess-ha04", owner: "staff:north:intruder" }), null);
  assert.equal(await otherTranscripts.read({ context: "intake", sessionId: "sess-ha04", owner: "browser" }), null, "contexts never mix");
  assert.equal(await taker.release(), true);

  // AC3.1: retention. An expired transcript is never returned and the expired-state sweep removes it.
  const shortLived = createTranscripts({ authority: a, retentionMs: 200 });
  const again = await leasesA.acquire("intake", "sess-ha04", { owner: "browser" });
  await shortLived.beginTurn(again, { context: "intake", sessionId: "sess-ha04", owner: "browser", kind: "upload", chars: 42 });
  await again.release();
  assert.ok(await shortLived.read({ context: "intake", sessionId: "sess-ha04", owner: "browser" }));
  await sleep(300);
  assert.equal(await shortLived.read({ context: "intake", sessionId: "sess-ha04", owner: "browser" }), null);
  await stateA.sweep();
  assert.equal(await a.read((t) => t.getState(TRANSCRIPT_TABLE, "intake:sess-ha04")), null, "swept");
  // The same sweep deletes the session's dead turn lease row, so abandoned sessions leave no lease behind.
  assert.equal(await a.read((t) => t.getLease("turn", "intake:sess-ha04")), null, "expired turn lease rows are swept");
}

test("HA-04 integration (SQLite): two lease clients on one clinic file contend for, fence and recover a turn lease and its transcript", async (t) => {
  await exercise(await sqliteClients(t));
});

if (process.env.VET_PG_TEST_URL) {
  test("HA-04 integration (PostgreSQL): two authority clients on one schema contend for, fence and recover a turn lease and its transcript", async (t) => {
    const clients = await postgresClients(t);
    const versions = (await clients.f.pool.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((row) => row.version);
    const shipped = (await readdir(new URL("../lib/storage/migrations/pg/", import.meta.url))).filter((name) => /^\d{3}-.*\.sql$/.test(name)).sort();
    assert.deepEqual(versions, shipped);
    assert.ok(versions.includes("007-chat-transcripts.sql"), "migration 007 adds the transcript table");
    await exercise(clients);
  });

  // A side-effect transaction that has checked its fence must be ordered against a takeover of the same lease: on
  // PostgreSQL the fence locks the lease row, so a concurrent takeover waits for the side effect to commit (or the side
  // effect fails and retries if the takeover committed first). Without the lock, SERIALIZABLE can commit both.
  test("HA-04 integration (PostgreSQL): a fenced side effect and a concurrent takeover of its turn lease are ordered", async (t) => {
    const { a, b } = await postgresClients(t);
    await createDurableState({ authority: a }).put("chat_sessions", { id: "sess-order", owner: "browser", data: {}, ttlMs: 60_000 });
    const holder = await createTurnLeases({ authority: a, ttlMs: 300 }).acquire("chat", "sess-order", { owner: "browser" });
    holder.stopRenewing();
    const fenced = deferred();
    const barrier = deferred();
    const sideEffect = a.write(async (tx) => {
      await holder.fence(tx);
      fenced.resolve();
      await barrier.promise;
      await tx.putState("pending_approvals", { id: "order-proposal", owner: "sess-order", data: { synthetic: true }, expiresAt: Date.now() + 60_000 });
    });
    await fenced.promise;
    await sleep(400); // the lease has now expired on the database clock
    let takenAt = null;
    const takeover = createTurnLeases({ authority: b, ttlMs: 5000 }).acquire("chat", "sess-order", { owner: "browser" }).then((handle) => { takenAt = Date.now(); return handle; });
    await sleep(500);
    assert.equal(takenAt, null, "the takeover waits while a side effect that passed its fence is still open");
    const committedAt = Date.now();
    barrier.resolve();
    await sideEffect;
    const taker = await takeover;
    assert.ok(taker && takenAt >= committedAt, "the takeover is ordered after the fenced side effect");
    assert.ok(await b.read((tx) => tx.getState("pending_approvals", "order-proposal")), "the side effect committed under the valid lease is kept");
    await assert.rejects(b.write((tx) => holder.fence(tx).catch((error) => { throw error; })), { code: "LEASE_FENCED" }, "after takeover the old holder is fenced");
    await taker.release();
  });
} else {
  test("HA-04 integration (PostgreSQL) skipped: set VET_PG_TEST_URL to run against PostgreSQL 16", { skip: true }, () => {});
}

// --- Two apps over one SQLite authority: busy, then recovery through the HTTP chat route -------------------------------
function fakeModel({ reply = "Synthetic reply.", gate } = {}) {
  const prompts = [];
  return {
    prompts,
    getSession: async () => {
      const listeners = new Set();
      return {
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        abort() {},
        async prompt(message) {
          prompts.push(message);
          if (gate) await gate.promise;
          for (const listener of listeners) listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: reply } });
        },
      };
    },
  };
}
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return browserFetch(`http://127.0.0.1:${server.address().port}`);
}
const ndjson = async (response) => (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
const chat = (fetch, sessionId, message) => fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify({ sessionId, message }) });

test("HA-04 integration (SQLite apps): a second replica answers busy during a turn, then rebuilds the session with a notice and an audit event", async (t) => {
  const { temp, other } = await sqliteClients(t);
  const env = { VET_MODE: "development", VET_TURN_LEASE_MS: "2000" };
  const gate = deferred();
  const modelA = fakeModel({ reply: "First answer.", gate });
  const appA = createApp({ dataStore: temp.store, env, approvals: createApprovalGate({ store: temp.store, timeoutMs: 1000 }), getSession: modelA.getSession });
  const modelB = fakeModel({ reply: "Recovered answer." });
  const appB = createApp({ dataStore: other, env, approvals: createApprovalGate({ store: other, timeoutMs: 1000 }), getSession: modelB.getSession });
  const fetchA = await listen(t, appA);
  const fetchB = await listen(t, appB);
  const sessionId = await issueSession({ fetch: fetchA });

  const running = chat(fetchA, sessionId, "Synthetic question one, owner mail owner.synthetic@example.test");
  while (modelA.prompts.length === 0) await sleep(5);
  const busy = await chat(fetchB, sessionId, "Synthetic question two");
  assert.equal(busy.status, 409, "AC1.5: the other replica refuses a parallel turn");
  assert.equal((await busy.json()).code, "SESSION_BUSY");
  // A same-context retry is refused on the owning replica too.
  assert.equal((await chat(fetchA, sessionId, "Synthetic retry")).status, 409, "same-context retry");
  assert.equal(modelA.prompts.length, 1, "none of the refused requests reached a model");
  assert.equal(modelB.prompts.length, 0);
  // Mixed contexts (MA-29): the session's text intake runs on the other replica while the chat turn is open.
  const intake = (fetch) => fetch("/api/upload", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" },
    body: JSON.stringify({ sessionId, filename: "notes.txt", content: "Synthetic free-text note about a new cat" }) });
  const parallelIntake = await ndjson(await intake(fetchB));
  assert.equal(parallelIntake.at(-1).type, "done", "intake is not blocked by the open chat turn");
  assert.equal(parallelIntake.some((event) => event.type === "notice"), false, "the intake context has no earlier turns to recover");
  gate.resolve();
  assert.equal((await ndjson(await running)).at(-1).type, "done");

  modelB.prompts.length = 0; // the intake turn's prompt
  // A's model session is gone from B's point of view: B rebuilds from the transcript and says so.
  const recovered = await ndjson(await chat(fetchB, sessionId, "Synthetic question two"));
  assert.deepEqual(recovered.filter((event) => event.type === "notice"), [{ type: "notice", code: SESSION_RECOVERED, message: RECOVERY_NOTICE }]);
  assert.ok(recovered.findIndex((event) => event.type === "notice") < recovered.findIndex((event) => event.type === "text"), "the notice comes before the answer");
  assert.equal(modelB.prompts.length, 1);
  assert.match(modelB.prompts[0], /^\[Server note: conversation handover\]/);
  assert.match(modelB.prompts[0], /Turn 1: staff message \(\d+ characters\); you answered\./);
  assert.match(modelB.prompts[0], /\[End of server note\]\n\nStaff message:\nSynthetic question two$/);
  assert.doesNotMatch(modelB.prompts[0].split("[End of server note]")[0], /Synthetic question one|example\.test|First answer/,
    "no earlier free text is replayed, so nothing historic can read as a fresh staff instruction");
  const rows = await temp.store.authority.read((tx) => tx.listState(TRANSCRIPT_TABLE, { now: null }));
  assert.deepEqual(rows.map((row) => row.id).sort(), [`chat:${sessionId}`, `intake:${sessionId}`], "one lease and one transcript per session context");
  assert.doesNotMatch(JSON.stringify(rows), /Synthetic question|Synthetic free-text|example\.test|First answer/, "the durable rows hold no free text");
  const events = await temp.store.listAuditEvents({ action: "agent_session.recovered" });
  assert.equal(events.length, 1, "AC3.2: the recovery read is audited");
  assert.deepEqual(events[0].metadata, { source: "chat", recordCount: 2 });
  assert.doesNotMatch(JSON.stringify(events[0]), /Synthetic question|example\.test/, "the audit event is value-free");

  // The next turn on B is a normal turn: no notice, no recovered context.
  const next = await ndjson(await chat(fetchB, sessionId, "Synthetic question three"));
  assert.equal(next.some((event) => event.type === "notice"), false);
  assert.equal(modelB.prompts[1], "Synthetic question three");

  // AC3.2: recovery fails closed when its read cannot be audited.
  const failing = new Proxy(other, { get(target, key) {
    if (key === "appendAuditEvent") return async (input, ...rest) => { if (input.action === "agent_session.recovered") throw new Error("synthetic audit outage"); return target.appendAuditEvent(input, ...rest); };
    return Reflect.get(target, key);
  } });
  const modelC = fakeModel({ reply: "Should not stream." });
  const fetchC = await listen(t, createApp({ dataStore: failing, env, approvals: createApprovalGate({ store: other, timeoutMs: 1000 }), getSession: modelC.getSession }));
  const refused = await chat(fetchC, sessionId, "Synthetic question four");
  assert.equal(refused.status, 503);
  assert.equal(modelC.prompts.length, 0, "no recovered text reaches the model or the stream without its audit event");
  const after = await ndjson(await chat(fetchB, sessionId, "Synthetic question five"));
  assert.equal(after.at(-1).type, "done", "AC1.4: the refused recovery released the turn lease");
});

test("HA-04 integration (SQLite apps): a session without a transcript (before #180) starts fresh with no notice", async (t) => {
  const { temp, other } = await sqliteClients(t);
  const env = { VET_MODE: "development" };
  const model = fakeModel();
  const fetchB = await listen(t, createApp({ dataStore: other, env, approvals: createApprovalGate({ store: other, timeoutMs: 1000 }), getSession: model.getSession }));
  const sessionId = await issueSession({ fetch: fetchB });
  const events = await ndjson(await chat(fetchB, sessionId, "Synthetic hello"));
  assert.equal(events.some((event) => event.type === "notice"), false);
  assert.equal(model.prompts[0], "Synthetic hello");
  assert.equal((await temp.store.listAuditEvents({ action: "agent_session.recovered" })).length, 0);
});

// --- AC1.3 barrier regression: a stale turn whose heartbeat stalled must not commit a proposal after takeover --------
test("HA-04 integration (SQLite apps): a stale turn waking after takeover cannot store a proposal; approvals committed under a valid lease stay", async (t) => {
  const { temp, other } = await sqliteClients(t);
  const env = { VET_MODE: "development", VET_TURN_LEASE_MS: "3000" };
  const gateA = createApprovalGate({ store: temp.store, state: createDurableState({ authority: temp.store.authority }), timeoutMs: 60_000 });
  const gateB = createApprovalGate({ store: other, state: createDurableState({ authority: other.authority }), timeoutMs: 60_000 });
  t.after(async () => { await gateA.releaseLocal(); await gateB.releaseLocal(); });
  const barrier = deferred();
  const woke = deferred();
  const outcomes = [];
  let turnsA = 0;
  // The fake model proposes through the approval gate with the turn's own run, exactly as the session tools do.
  const proposing = (gate, name, { stall } = {}) => async (sessionId, context, actor, run) => {
    const listeners = new Set();
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      abort() {},
      async prompt() {
        const turn = ++turnsA;
        if (stall && turn === 2) { await barrier.promise; }
        const proposed = gate.propose(sessionId, "upsert_patient", { name: `${name} ${turn}`, species: "dog" }, context, actor, { run });
        const first = await Promise.race([proposed, new Promise((resolve) => setTimeout(() => resolve("pending"), 300))]);
        outcomes.push({ name, turn, outcome: first === "pending" ? "pending" : first });
        if (stall && turn === 2) woke.resolve();
        for (const listener of listeners) listener({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ok" } });
      },
    };
  };
  const fetchA = await listen(t, createApp({ dataStore: temp.store, env, approvals: gateA, getSession: proposing(gateA, "Synthetic A", { stall: true }) }));
  const fetchB = await listen(t, createApp({ dataStore: other, env, approvals: gateB, getSession: proposing(gateB, "Synthetic B") }));
  const sessionId = await issueSession({ fetch: fetchA });

  // Turn 1 on A, under a valid lease: its proposal is stored and stays pending.
  await ndjson(await chat(fetchA, sessionId, "Synthetic one"));
  assert.deepEqual(outcomes.map((o) => o.outcome), ["pending"]);
  // Turn 2 on A stalls at the barrier; its heartbeat is lost (the lease row lapses as if the process were paused).
  const stalled = chat(fetchA, sessionId, "Synthetic two");
  while (turnsA < 2) await sleep(5);
  await temp.store.authority.write((tx) => tx.getLease("turn", `chat:${sessionId}`).then((row) => tx.putLease({ ...row, kind: "turn", key: `chat:${sessionId}`, expiresAt: 0 })));
  // B takes the turn over and proposes under its own, newer lease.
  const taken = await ndjson(await chat(fetchB, sessionId, "Synthetic three"));
  assert.equal(taken.at(-1).type, "done");
  // The stale turn wakes and tries to store a proposal with its old lease generation.
  barrier.resolve();
  await woke.promise;
  await stalled.then((response) => response.text()).catch(() => null);
  const stale = outcomes.find((o) => o.name === "Synthetic A" && o.turn === 2);
  assert.equal(stale.outcome.approved, false, "the stale turn's proposal is refused");
  assert.equal(stale.outcome.code, "turn_fenced");
  const pending = (await gateB.list(sessionId)).map((action) => action.changes.find((change) => change.field === "name")?.after).sort();
  assert.deepEqual(pending, ["Synthetic A 1", "Synthetic B 3"], "the approval committed under a valid lease is kept; the fenced one was never stored");
});
