// #233 end-to-end: the normal chat and approval endpoints, driven through both orders of the approve-versus-expiry
// race with a scripted model (no live LLM) over the real SQLite clinic authority. The agent's tool call is the real
// #17 session tool; ordering comes only from barriers (proposal recorded, decision settled) and the controlled
// clock, and expiry is decided by the gate's sweep (the server's recovery path) on that clock. No real sleep.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server.js";
import { createSessionTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore } from "./helpers/app.js";
import { controlledClock, proposalEvidence, raceGate } from "./helpers/approvalRace.js";

const seed = { patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat", owner: { name: "Ari Example", phone: "555-0100" } }] };

// Deterministic stand-in for the model: each turn runs the next scripted tool call through the real session tools.
function scriptedSessions({ dataStore, approvals, workflow, script }) {
  return async (sessionId, context, actor, run) => {
    const listeners = new Set();
    const tools = createSessionTools({ store: dataStore, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const emit = (event) => { for (const listener of listeners) listener(event); };
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        const [toolCallId, name, args] = script.shift();
        emit({ type: "tool_execution_start", toolCallId, toolName: name, args });
        const result = await tools.find((candidate) => candidate.name === name).execute(toolCallId, args);
        emit({ type: "tool_execution_end", toolCallId, toolName: name, isError: false });
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: result.content[0].text } });
      },
    };
  };
}

const lines = (body) => body.trim().split("\n").map((line) => JSON.parse(line));

test("233 e2e (AC2/AC3): chat turns through the HTTP approval endpoint settle once in both race orders, and the loser changes nothing", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const clock = controlledClock();
  const race = raceGate({ store: temp.store, authority: temp.store.authority, clock });
  t.after(() => race.gate.releaseLocal());
  const script = [
    ["call_approve_first", "upsert_patient", { id: "p-1", name: "Approved Race Cat" }],
    ["call_expire_first", "upsert_patient", { id: "p-1", name: "Expired Race Cat" }],
  ];
  const server = createApp({
    dataStore: temp.store, approvals: race.gate, workflow: race.workflow, env: { VET_MODE: "development", HOST: "127.0.0.1" },
    getSession: scriptedSessions({ dataStore: temp.store, approvals: race.gate, workflow: race.workflow, script }),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const post = (route, body) => fetch(route, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
  const { sessionId } = await (await post("/api/session", {})).json();
  const listed = async () => (await (await fetch(`/api/actions?sessionId=${sessionId}`)).json()).map((action) => action.id);
  const patient = async () => (await temp.store.findPatient({ id: "p-1" })).name;
  const mutations = async () => (await temp.store.listAuditEvents({ limit: 10000 })).filter((event) => /^patient\./.test(event.action)).length;

  // Order 1: staff approve over HTTP one millisecond before the deadline; the expiry that follows loses.
  const turnOne = post("/api/chat", { sessionId, message: "rename the synthetic cat" }).then(async (response) => ({ status: response.status, body: await response.text() }));
  const first = await race.recorded();
  assert.deepEqual(await listed(), [first]);
  clock.advanceClock(race.ttlMs - 1);
  assert.deepEqual(await listed(), [first], "just before the deadline it is still pending");
  const approved = await post(`/api/actions/${first}/approve`, { sessionId });
  assert.equal(approved.status, 200);
  assert.deepEqual(await approved.json(), { status: "approved" });
  assert.equal(await race.settled(first), "approved");
  const one = await turnOne;
  assert.equal(one.status, 200);
  assert.equal(lines(one.body).at(-1).type, "done");
  assert.match(one.body, /Approved Race Cat/);
  clock.advanceClock(1 + race.ttlMs);
  assert.equal(await race.gate.sweepExpired(), 0, "the losing expiry takes nothing");
  assert.equal(await patient(), "Approved Race Cat");
  assert.equal(await mutations(), 1);

  // Order 2: the deadline passes and the sweep expires it; the approval that follows loses.
  const turnTwo = post("/api/chat", { sessionId, message: "rename it again" }).then(async (response) => ({ status: response.status, body: await response.text() }));
  const second = await race.recorded();
  assert.deepEqual(await listed(), [second]);
  clock.advanceClock(race.ttlMs);
  assert.deepEqual(await listed(), [], "at the deadline it is no longer offered for review");
  assert.equal(await race.gate.sweepExpired(), 1);
  assert.equal(await race.settled(second), "expired");
  const two = await turnTwo;
  assert.equal(two.status, 200);
  assert.match(two.body, /approval timeout/);
  assert.doesNotMatch(two.body, /Expired Race Cat/);
  assert.equal((await post(`/api/actions/${second}/approve`, { sessionId })).status, 404, "the losing approval is refused");
  assert.equal((await post(`/api/actions/${second}/reject`, { sessionId })).status, 404);
  assert.equal(await patient(), "Approved Race Cat", "the losing approval changes no record");
  assert.equal(await mutations(), 1);

  for (const [id, terminal, applied] of [[first, "approved", 1], [second, "expired", 0]]) {
    const evidence = await proposalEvidence(temp.store, id);
    assert.deepEqual(evidence.terminals.map((event) => event.metadata.terminal), [terminal], "exactly one terminal audit event");
    assert.equal(evidence.mutations.length, applied);
  }
  const all = await temp.store.listAuditEvents({ limit: 10000 });
  assert.equal(all.filter((event) => event.action === WORKFLOW_ACTIONS.proposalTerminal).length, 2);
  assert.deepEqual(all.filter((event) => event.action === "approval_approve").map((event) => event.target.id), [first], "only the winning approval is a decision event");
  assert.deepEqual(await race.state.list("pending_approvals", { anyAge: true }), []);
});
