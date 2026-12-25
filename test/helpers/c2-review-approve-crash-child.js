// Cycle 2 review (#17): a real process that approves a proposal, commits the change through the real
// SQLite store, and is SIGKILLed at the moment it starts writing the proposal's "approved" terminal.
// This is the plan's "commit then process death" edge case.
// Usage: node c2-review-approve-crash-child.js <dataDir>
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { agentExecutor, createWorkflowAudit, WORKFLOW_ACTIONS } from "../../lib/workflowAudit.js";
import { createApprovalGate } from "../../lib/approvalGate.js";

const [dataDir] = process.argv.slice(2);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
const dying = Object.create(store);
dying.appendAuditEvent = (input) => {
  if (input.action === WORKFLOW_ACTIONS.proposalTerminal) process.kill(process.pid, "SIGKILL");
  return store.appendAuditEvent(input);
};
const executor = agentExecutor(null);
const workflow = createWorkflowAudit({ dataStore: dying, executor });
const gate = createApprovalGate({ store, workflow, executor, timeoutMs: 60_000 });
const initiator = { type: "staff", id: "crash-staff", clinicId: null, role: "veterinarian" };
const reviewer = { type: "staff", id: "crash-admin", clinicId: null, role: "admin" };

const run = await workflow.startRun({ initiator, source: "chat" });
const operation = await workflow.toolStart(run, { tool: "upsert_patient", toolCallId: "call_commit_crash" });
gate.propose("crash-session", "upsert_patient", { id: "p-1", name: "Committed Cat" }, "chat", initiator, { run, operation });
// propose() reads the existing record before it parks the proposal.
let pending;
while (!pending) { [pending] = await gate.list("crash-session"); if (!pending) await new Promise((resolve) => setTimeout(resolve, 5)); }
await gate.whenRecorded(pending.id);
const decision = await store.appendAuditEvent({
  action: "approval_approve", outcome: "success", actor: reviewer, target: { type: "approval_action", id: pending.id },
  runId: run.runId, requestId: "c2-review-http-1", metadata: { decision: "approve", source: "http" },
});
process.stdout.write(`${JSON.stringify({ runId: run.runId, proposalId: pending.id, decisionId: decision.eventId })}\n`);
await gate.approve("crash-session", pending.id, reviewer, { requestId: "c2-review-http-1", causationId: decision.eventId });
process.stdout.write("unreachable\n");
