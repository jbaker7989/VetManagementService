// #249 INTEGRATION: real tool diagnostics. Chat turns cross the HTTP chat route (createApp's streamTurn), the real
// session tools (lib/tools.js, unchanged) and a real temp store, and reach a real createAudit tracker with a controlled
// clock. Many sessions turn over and the tracker stays bounded; one session that crosses the bulk-read threshold still
// raises its alert, with no record value in the line. Only the model is a deterministic stand-in. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp, DEFAULT_LIMITS } from "../server.js";
import { auditTrackerSettings, createAudit } from "../lib/audit.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { FIND_BY_NAME, SEED_PATIENT, leakedValues } from "./helpers/operationalLogFixture.js";

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });

const find = ["find_patient", FIND_BY_NAME];
const propose = ["upsert_patient", { id: SEED_PATIENT.id, breed: "Synthetic revised breed" }];

// Deterministic stand-in for the model only: each turn runs real tool calls, as pi would.
function scriptedSessions({ dataStore, approvals, workflow, callsFor }) {
  return async (sessionId, context, actor, run) => {
    const listeners = new Set();
    const tools = createSessionTools({ store: dataStore, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const emit = (event) => { for (const listener of listeners) listener(event); };
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        for (const [n, [toolName, args]] of callsFor(sessionId).entries()) {
          const toolCallId = `call_${n}`;
          emit({ type: "tool_execution_start", toolCallId, toolName, args: structuredClone(args) });
          await tools.find((candidate) => candidate.name === toolName).execute(toolCallId, structuredClone(args));
          emit({ type: "tool_execution_end", toolCallId, toolName, isError: false });
        }
      },
    };
  };
}

test("#249 integration AC1/AC2: session turnover through real tool calls keeps the tracker bounded, and a heavy session still alerts", async (t) => {
  const temp = await createTempStore({ patients: [structuredClone(SEED_PATIENT)] });
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const approvals = createApprovalGate({ store: temp.store, workflow, executor, timeoutMs: 5000 });
  const clock = { t: 5_000_000 };
  const lines = [];
  const audit = createAudit({ sink: (entry) => lines.push(JSON.stringify(entry)), now: () => clock.t, windowMs: 100, maxTrackedKeys: 16 });
  const stats = () => audit.trackerStats?.() ?? { evictions: {} };
  let heavy = null;
  const app = createApp({
    dataStore: temp.store, approvals, workflow, audit, limits: { ...DEFAULT_LIMITS, chatPerWindow: 1000 },
    getSession: scriptedSessions({ dataStore: temp.store, approvals, workflow,
      callsFor: (sessionId) => Array(sessionId === heavy ? 21 : 1).fill(find) }),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await temp.close(); });
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const turn = async (sessionId) => {
    const response = await fetch("/api/chat", json({ sessionId, message: "Find the patient" }));
    assert.equal(response.status, 200);
    const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.at(-1).type, "done", JSON.stringify(events));
  };

  // 40 sessions turn over: each makes one real find_patient call, then its window expires.
  const turnover = [];
  for (let i = 0; i < 40; i++) {
    const sessionId = await issueSession({ fetch });
    turnover.push(sessionId);
    await turn(sessionId);
    clock.t += 101;
  }
  const toolLines = lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === "tool_call");
  assert.equal(toolLines.length, 40, "every real tool call was diagnosed");
  assert.equal(new Set(toolLines.map((entry) => entry.sessionId)).size, 40);
  assert.ok(stats().keys <= 1, `turnover leaves at most the last session's window (${stats().keys})`);
  assert.ok(stats().evictions.expired >= 39);

  // One session crosses the bulk-read threshold (20) in a single turn: exactly its 21st read alerts.
  heavy = await issueSession({ fetch });
  await turn(heavy);
  const alerts = lines.map((line) => JSON.parse(line)).filter((entry) => entry.level === "alert");
  assert.deepEqual(alerts.map(({ event, sessionId, threshold, windowMs }) => ({ event, sessionId, threshold, windowMs })),
    [{ event: "bulk_reads", sessionId: heavy, threshold: 20, windowMs: 100 }]);
  assert.ok(stats().keys <= 2);
  assert.ok(stats().stamps <= 21 + 1, "the heavy window is capped at threshold + 1 stamps");
  assert.deepEqual(leakedValues(lines.join("\n")), [], "no synthetic record value in any operational line");
  for (const sessionId of turnover) assert.ok(!alerts.some((entry) => entry.sessionId === sessionId), "turnover sessions raise no alert");
});

test("#299 integration AC1/AC3: interleaved chat tool calls retain both windows at cap 1", { timeout: 30_000 }, async (t) => {
  const temp = await createTempStore({ patients: [structuredClone(SEED_PATIENT)] });
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const approvals = createApprovalGate({ store: temp.store, workflow, executor, timeoutMs: 50 });
  const lines = [];
  const audit = createAudit({
    ...auditTrackerSettings({ VET_AUDIT_TRACKER_MAX_KEYS: "1" }),
    sink: (entry) => lines.push(entry), now: () => 5000,
  });
  const turns = [
    Array(6).fill([find, propose]).flat(),
    Array(15).fill(find),
  ];
  const app = createApp({ dataStore: temp.store, approvals, workflow, audit,
    getSession: scriptedSessions({ dataStore: temp.store, approvals, workflow, callsFor: () => turns.shift() }) });
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => { server.closeAllConnections(); server.close(); await temp.close(); });
  await once(server, "listening");
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const sessionId = await issueSession({ fetch });
  for (const expectedTools of [12, 15]) {
    const response = await fetch("/api/chat", json({ sessionId, message: "Check the patient record" }));
    const body = await response.text();
    assert.equal(response.status, 200, body);
    const events = body.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.at(-1).type, "done", body);
    assert.equal(events.filter(({ type }) => type === "tool_end").length, expectedTools);
  }
  const durable = await temp.store.listAuditEvents({ limit: 1000 });
  assert.equal(durable.filter(({ action }) => action === "workflow.proposal").length, 6);
  const alerts = lines.filter(({ level }) => level === "alert");
  assert.deepEqual(alerts.map(({ event, sessionId: id }) => [event, id]),
    [["repeated_mutation_proposals", sessionId], ["bulk_reads", sessionId]]);
});
