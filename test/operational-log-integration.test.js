// #245 INTEGRATION: real tool calls cross the HTTP chat and intake routes (createApp's streamTurn), the real session
// tools, a real temp store and the real durable workflow audit, and emit through a real createAudit sink. The captured
// operational lines carry tool identity and reviewed field names only; the durable workflow audit still records each
// tool with its typed scope. Only the model is a deterministic stand-in. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server.js";
import { createAudit } from "../lib/audit.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { WORKFLOW_ACTIONS, agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";
import { browserFetch, createTempStore, issueSession } from "./helpers/app.js";
import { FIND_BY_NAME, INTAKE_TEXT, PATIENT_EDIT, SEED_PATIENT, VISIT_EDIT, leakedValues } from "./helpers/operationalLogFixture.js";

const json = (body) => ({ method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "vet-agent" }, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Deterministic stand-in for the model only: it drives the real session tools exactly as pi does.
function scriptedSessions({ dataStore, approvals, workflow, script }) {
  return async (sessionId, context, actor, run) => {
    const listeners = new Set();
    const tools = createSessionTools({ store: dataStore, approvals, workflow, sessionId, context, actor, currentRun: () => run });
    const emit = (event) => { for (const listener of listeners) listener(event); };
    return {
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt() {
        for (const [toolCallId, name, args] of script[context].shift()) {
          emit({ type: "tool_execution_start", toolCallId, toolName: name, args: structuredClone(args) });
          await tools.find((candidate) => candidate.name === name).execute(toolCallId, structuredClone(args));
          emit({ type: "tool_execution_end", toolCallId, toolName: name, isError: false });
        }
      },
    };
  };
}

test("#245 integration AC1/AC2: chat and intake tool calls reach the shared sink as metadata only, and the durable audit is unchanged", async (t) => {
  const temp = await createTempStore({ patients: [structuredClone(SEED_PATIENT)] });
  const executor = agentExecutor(null);
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor });
  const approvals = createApprovalGate({ store: temp.store, workflow, executor, timeoutMs: 5000 });
  const { owner, ...patientEdit } = PATIENT_EDIT;
  const visitEdit = { ...VISIT_EDIT, treatmentLog: VISIT_EDIT.treatmentLog.map(({ note }) => ({ note })) };
  const script = {
    chat: [[["call_find", "find_patient", FIND_BY_NAME], ["call_edit", "upsert_patient", patientEdit]]],
    intake: [[["call_visit", "upsert_visit", visitEdit]]],
  };
  const lines = [];
  // The sink serializes each entry the way the default stdout sink does, so the test sees the bytes an operator would.
  const audit = createAudit({ sink: (entry) => lines.push(JSON.stringify(entry)) });
  const app = createApp({ dataStore: temp.store, approvals, workflow, audit, getSession: scriptedSessions({ dataStore: temp.store, approvals, workflow, script }) });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await temp.close(); });
  const fetch = browserFetch(`http://127.0.0.1:${server.address().port}`);
  const sessionId = await issueSession({ fetch });

  // Approves each proposal the turn makes until its stream ends.
  async function turn(route, body) {
    const response = await fetch(route, json({ sessionId, ...body }));
    assert.equal(response.status, 200);
    const text = response.text();
    let settled = false;
    text.finally(() => { settled = true; });
    while (!settled) {
      const pending = await (await fetch(`/api/actions?sessionId=${sessionId}`)).json();
      for (const action of pending) {
        const localFields = action.tool === "upsert_patient" ? { owner } : { performedBy: VISIT_EDIT.treatmentLog.map((entry) => entry.performedBy) };
        assert.equal((await fetch(`/api/actions/${action.id}/approve`, json({ sessionId, localFields }))).status, 200);
      }
      await sleep(10);
    }
    const events = (await text).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(events.at(-1).type, "done", JSON.stringify(events));
  }
  await turn("/api/chat", { message: "Update Pickle's record" });
  await turn("/api/upload", { filename: "note.txt", content: INTAKE_TEXT });

  const saved = await temp.store.listPatients();
  assert.equal(saved.find((patient) => patient.id === SEED_PATIENT.id).name, PATIENT_EDIT.name, "the real edit was approved and saved");
  assert.equal(saved.find((patient) => patient.id === SEED_PATIENT.id).owner.phone, owner.phone);

  assert.deepEqual(leakedValues(lines.join("\n")), [], "no synthetic record value in any operational line");
  const toolLines = lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === "tool_call");
  assert.deepEqual(toolLines.map(({ tool, source, fields, unreviewedFieldCount }) => ({ tool, source, fields, unreviewedFieldCount })), [
    { tool: "find_patient", source: "chat", fields: ["name", "ownerName"], unreviewedFieldCount: 0 },
    { tool: "upsert_patient", source: "chat", fields: Object.keys(patientEdit).sort(), unreviewedFieldCount: 0 },
    { tool: "upsert_visit", source: "intake", fields: Object.keys(visitEdit).sort(), unreviewedFieldCount: 0 },
  ]);
  for (const entry of toolLines) assert.equal(entry.sessionId, sessionId);

  // AC2: the authorized durable audit still records each tool, its disclosed scope and its proposal.
  const durable = await temp.store.listAuditEvents({ limit: 10_000 });
  const starts = durable.filter((event) => event.action === WORKFLOW_ACTIONS.toolStart).map((event) => event.metadata.tool);
  assert.deepEqual(starts, toolLines.map((entry) => entry.tool), "each operational tool_call matches a durable workflow.tool_start");
  const findResult = durable.find((event) => event.action === WORKFLOW_ACTIONS.toolResult && event.metadata.tool === "find_patient");
  assert.deepEqual(findResult.scope?.recordIds, [SEED_PATIENT.id]);
  assert.equal(durable.filter((event) => event.action === WORKFLOW_ACTIONS.proposal).length, 2);
  assert.ok(durable.some((event) => event.action === "patient.update"));
});
