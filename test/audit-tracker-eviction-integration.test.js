// #249 INTEGRATION: real tool diagnostics. Chat turns cross the HTTP chat route (createApp's streamTurn), the real
// session tools (lib/tools.js, unchanged) and a real temp store, and reach a real createAudit tracker with a controlled
// clock. Many sessions turn over and the tracker stays bounded; one session that crosses the bulk-read threshold still
// raises its alert, with no record value in the line. Only the model is a deterministic stand-in. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp, DEFAULT_LIMITS } from "../server.js";
import { createAudit } from "../lib/audit.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { FIND_BY_NAME, SEED_PATIENT, leakedValues } from "./helpers/operationalLogFixture.js";

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });

// Deterministic stand-in for the model only: each turn runs `reads` real find_patient tool calls, as pi would.
function scriptedSessions({ dataStore, approvals, workflow, readsFor }) {
  return async (sessionId, context, actor, run) => {
    const listeners = new Set();
    const tools = createSessionTools({ store: dataStore, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const find = tools.find((candidate) => candidate.name === "find_patient");
    const emit = (event) => { for (const listener of listeners) listener(event); };
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        for (let n = 0; n < readsFor(sessionId); n++) {
          const toolCallId = `call_${n}`;
          emit({ type: "tool_execution_start", toolCallId, toolName: "find_patient", args: structuredClone(FIND_BY_NAME) });
          await find.execute(toolCallId, structuredClone(FIND_BY_NAME));
          emit({ type: "tool_execution_end", toolCallId, toolName: "find_patient", isError: false });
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
    getSession: scriptedSessions({ dataStore: temp.store, approvals, workflow, readsFor: (sessionId) => (sessionId === heavy ? 21 : 1) }),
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
