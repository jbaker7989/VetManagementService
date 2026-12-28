import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { runToolCall } from "@earendil-works/pi-agent-core";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools } from "../lib/tools.js";
import { agentExecutor, createWorkflowAudit, WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { createTempStore } from "./helpers/app.js";
import { LEAK, PATIENT, hiddenFault } from "./helpers/hidden-error-fixture.js";

const anonymous = { type: "anonymous", id: null, clinicId: null, role: null };

test("#252 AC1–AC3 integration: the model tool and SQLite approval keep their failure contracts", { timeout: 15000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  await temp.store.authority.ready();
  const sqlite = new DatabaseSync(temp.store.authority.file);
  try {
    // Surface an actual driver error with a synthetic value. The trigger only touches test data.
    sqlite.exec(`CREATE TRIGGER synthetic_write_fault BEFORE INSERT ON records
      WHEN NEW.collection = 'patients' BEGIN SELECT RAISE(ABORT, 'EIO: ${PATIENT}'); END;`);
  } finally {
    sqlite.close();
  }
  let driverError;
  const store = { ...temp.store, upsertPatient: async (...args) => {
    try {
      return await temp.store.upsertPatient(...args);
    } catch (error) {
      driverError = error.cause;
      // Exercise a driver reaching the hidden path. The real store normally exposes its fixed wrapper message.
      throw driverError ?? error;
    }
  } };
  const workflow = createWorkflowAudit({ dataStore: store, executor: agentExecutor(null) });
  const run = await workflow.startRun({ initiator: anonymous, source: "chat" });
  const gate = createApprovalGate({ store, workflow, timeoutMs: 10000 });
  t.after(() => gate.cancelAll());
  const lines = [];
  t.mock.method(console, "error", (message) => lines.push(message));
  const sessionId = randomUUID();
  const requestId = randomUUID();
  const baselineTools = createSessionTools({ store, approvals: gate, workflow, sessionId, context: "chat", currentRun: () => run });
  const toolCall = { type: "toolCall", id: "test-252", name: "upsert_patient", arguments: { name: "Synthetic Record", species: "cat" } };
  const message = { role: "assistant", content: [toolCall] };
  const invoke = (tools) => runToolCall(toolCall, { tools, assistantMessage: message, context: { messages: [message], tools } });
  const pending = invoke(baselineTools);
  let action;
  for (let i = 0; i < 200 && !action; i += 1) {
    [action] = await gate.list(sessionId);
    if (!action) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(action, "the tool queued a proposal");
  await gate.whenRecorded(action.id);
  await assert.rejects(() => gate.approve(sessionId, action.id, anonymous, { requestId }), (error) => error === driverError && error.code === "ERR_SQLITE_ERROR");
  const outcome = await pending;
  assert.deepEqual(outcome.result.content, [{ type: "text", text: "Change cancelled: saving failed: the clinic records could not be updated. Nothing was saved." }]);
  assert.deepEqual(await temp.store.listPatients(), []);
  const [terminal] = await temp.store.listAuditEvents({ action: WORKFLOW_ACTIONS.proposalTerminal, requestId: action.id });
  assert.deepEqual({ outcome: terminal.outcome, runId: terminal.runId, metadata: terminal.metadata }, {
    outcome: "failure", runId: run.runId, metadata: { source: "chat", terminal: "failed", reason: "error" },
  });
  const [toolResult] = await temp.store.listAuditEvents({ action: WORKFLOW_ACTIONS.toolResult });
  assert.deepEqual({ outcome: toolResult.outcome, metadata: toolResult.metadata }, {
    outcome: "denied", metadata: { source: "chat", tool: "upsert_patient" },
  });
  await workflow.endRun(run);
  assert.doesNotMatch(lines.join("\n"), LEAK);
  assert.ok(lines.some((line) => line.endsWith(
    `approval apply: hidden from client (io_error) class=Error code=ERR_SQLITE_ERROR correlationId=${requestId}`,
  )), lines.join("\n"));
});

test("#252 AC1–AC3 integration: an SDK read rejects with the same model response and safe stderr", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  await temp.store.authority.ready();
  const store = { ...temp.store, listPatients: async () => { throw hiddenFault("list_patients"); } };
  const tools = createSessionTools({ store, sessionId: randomUUID(), context: "chat" });
  const toolCall = { type: "toolCall", id: PATIENT, name: "list_patients", arguments: {} };
  const message = { role: "assistant", content: [toolCall] };
  const lines = [];
  t.mock.method(console, "error", (value) => lines.push(value));
  const outcome = await runToolCall(toolCall, { tools, assistantMessage: message, context: { messages: [message], tools } });
  assert.equal(outcome.isError, true);
  assert.deepEqual(outcome.result.content, [{ type: "text", text: "The list_patients tool failed; no data was returned." }]);
  assert.doesNotMatch(lines.join("\n"), LEAK);
  assert.ok(lines.some((line) => line.endsWith("tool list_patients: hidden from client (io_error) class=Error code=EIO")), lines.join("\n"));
});
