// Real separate process for #17 crash/restart tests. It opens the clinic store, starts an agent run,
// leaves a proposal pending and begins an external delivery attempt, then SIGKILLs itself in the
// middle of the side effect, so no terminal or outcome event can be written by this process. Its delivery
// claim uses a short injected lease (200 ms) so recovery may declare the outcome unknown soon after.
// Usage: node workflow-crash-child.js <dataDir>
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { agentExecutor, createWorkflowAudit } from "../../lib/workflowAudit.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createDeliveryOutbox, createSyntheticTransport } from "../../lib/deliveryOutbox.js";

const [dataDir] = process.argv.slice(2);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
const executor = agentExecutor(null);
const workflow = createWorkflowAudit({ dataStore: store, executor });
const gate = createApprovalGate({ store, workflow, executor, timeoutMs: 60_000 });
const initiator = { type: "staff", id: "crash-staff", clinicId: null, role: "veterinarian" };

const run = await workflow.startRun({ initiator, source: "chat" });
const operation = await workflow.toolStart(run, { tool: "upsert_patient", toolCallId: "call_crash" });
gate.propose("crash-session", "upsert_patient", { name: "Crash Cat", species: "cat" }, "chat", initiator, { run, operation });
const [pending] = await gate.list("crash-session");
await gate.whenRecorded(pending.id);

const transport = createSyntheticTransport({
  // The side effect happens, then the process dies before it can record the outcome.
  onSend: ({ recipientId }) => { if (recipientId === "r-2") process.kill(process.pid, "SIGKILL"); },
});
const outbox = createDeliveryOutbox({ dataStore: store, actor: { type: "system", id: "delivery", clinicId: null, role: "service" }, transports: { synthetic: transport }, leaseMs: 200 });
process.stdout.write(`${JSON.stringify({ runId: run.runId, proposalId: pending.id })}\n`);
await outbox.deliver({ operationId: "notify-crash-1", channel: "synthetic", recipientIds: ["r-1", "r-2"], runId: run.runId, initiator, causationId: operation.startEventId });
process.stdout.write("unreachable\n");
