// #87 F3 (Codex validation): a store read that fails before the guarded saving path (findPatient while a proposal is
// built, or any read tool) used to throw raw driver text, which the agent SDK hands to the model as the tool result.
// Every model-facing tool now passes its rejection through publicMessage. Driven by the SDK's own runToolCall, the
// same execution and error conversion as a model-issued tool call; no provider is called.
import test from "node:test";
import assert from "node:assert/strict";
import { runToolCall } from "@earendil-works/pi-agent-core";
import { createTempStore } from "./helpers/app.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionTools, createVetTools } from "../lib/tools.js";
import { agentExecutor, createWorkflowAudit } from "../lib/workflowAudit.js";

const IOERR = "SQLITE_IOERR: /var/lib/vetscribe/clinic.db disk I/O error";
const LEAK = /SQLITE_IOERR|\/var\/lib|clinic\.db/;
const anonymous = { type: "anonymous", id: null, clinicId: null, role: null };

async function callTool(tools, name, args, id = "call-1") {
  const toolCall = { type: "toolCall", id, name, arguments: args };
  const assistantMessage = { role: "assistant", content: [toolCall] };
  return runToolCall(toolCall, { tools, assistantMessage, context: { messages: [assistantMessage], tools } });
}
const textOf = (outcome) => outcome.result.content.map((part) => part.text).join("");

function capturingLog(t) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  t.after(() => { console.error = original; });
  return lines;
}

async function fixture(t, storeOverrides) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Synthetic", species: "cat" }] });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: agentExecutor(null) });
  const run = await workflow.startRun({ initiator: anonymous, source: "chat" });
  const store = { ...temp.store, ...storeOverrides };
  const gate = createApprovalGate({ store, workflow, timeoutMs: 2000 });
  t.after(async () => { await gate.cancelAll(); await workflow.endRun(run, { outcome: "failure", reason: "agent_error" }).catch(() => {}); await temp.close(); });
  const tools = createSessionTools({ store, approvals: gate, workflow, sessionId: "s1", context: "chat", currentRun: () => run });
  return { temp, gate, tools };
}

test("integration F3: a proposal whose findPatient throws gives the model generic text and logs the reason code", async (t) => {
  const lines = capturingLog(t);
  const failing = async () => { throw new Error(IOERR); };
  // #151: a proposal reads its record (and revision sequence) through findVersion; both reads fail here.
  const { tools } = await fixture(t, { findPatient: failing, findVersion: failing });
  const outcome = await callTool(tools, "upsert_patient", { id: "p-1", breed: "Synthetic breed" });
  assert.equal(outcome.isError, true);
  assert.equal(textOf(outcome), "The upsert_patient tool failed; nothing was saved.");
  assert.doesNotMatch(JSON.stringify(outcome), LEAK);
  assert.ok(lines.some((line) => /tool upsert_patient: hidden from client \(io_error\) class=Error correlationId=[a-f0-9-]{36}$/.test(line)), lines.join("\n"));
  assert.doesNotMatch(lines.join("\n"), LEAK);
});

test("integration F3: an untraced read tool that throws gives the model generic text", async (t) => {
  const lines = capturingLog(t);
  const temp = await createTempStore();
  t.after(() => temp.close());
  const store = { ...temp.store, listPatients: async () => { throw new Error(IOERR); } };
  const tools = createVetTools(store, async () => ({ approved: false, reason: "no" }), "chat");
  const outcome = await callTool(tools, "list_patients", {});
  assert.equal(outcome.isError, true);
  assert.equal(textOf(outcome), "The list_patients tool failed; no data was returned.");
  assert.doesNotMatch(JSON.stringify(outcome), LEAK);
  assert.ok(lines.some((line) => /tool list_patients: hidden from client \(io_error\)/.test(line)));
});

test("integration F3: the Rx agent's consult-scoped read gives the model generic text", async (t) => {
  capturingLog(t);
  const temp = await createTempStore();
  t.after(() => temp.close());
  const store = { ...temp.store, findPatient: async () => { throw new Error(IOERR); } };
  const tools = createVetTools(store, async () => ({ approved: false, reason: "read-only agent" }), "rx", { consult: { patientId: "p-1" } });
  const outcome = await callTool(tools, "find_patient", { id: "p-1" });
  assert.equal(outcome.isError, true);
  assert.equal(textOf(outcome), "The find_patient tool failed; no data was returned.");
  assert.doesNotMatch(JSON.stringify(outcome), LEAK);
});

test("integration F3: exposed errors still reach the model through the wrapper and through saving", async (t) => {
  const lines = capturingLog(t);
  const exposed = Object.assign(new Error("No patient with id p-1"), { expose: true });
  const thrown = await fixture(t, { findPatient: async () => { throw exposed; }, findVersion: async () => { throw exposed; } });
  const shown = await callTool(thrown.tools, "upsert_patient", { id: "p-1", breed: "x" });
  assert.equal(shown.isError, true);
  assert.equal(textOf(shown), "No patient with id p-1");
  assert.ok(!lines.some((line) => /hidden from client/.test(line)), "a shown error is not logged as hidden");

  // The real store's own refusal for an id that does not exist, through propose, approval and saving.
  const real = await fixture(t, {});
  const pending = callTool(real.tools, "upsert_patient", { id: "p-missing", name: "Ghost" }, "call-2");
  let action;
  for (let i = 0; i < 200 && !action; i += 1) { [action] = await real.gate.list("s1"); if (!action) await new Promise((r) => setTimeout(r, 5)); }
  await real.gate.approve("s1", action.id).catch(() => {});
  const saved = await pending;
  assert.match(textOf(saved), /No patient with id p-missing/);
});
