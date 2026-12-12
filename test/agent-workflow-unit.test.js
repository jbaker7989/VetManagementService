// #17 unit tests: run/operation context, terminal-state transitions, closed metadata vocabulary,
// disclosure ordering and delivery planning, each in isolation from the SQLite authority.
import test from "node:test";
import assert from "node:assert/strict";
import { validateMetadata } from "../lib/auditEvents.js";
import {
  AGENT_EXECUTOR_ID,
  TERMINAL_STATES,
  WORKFLOW_ACTIONS,
  WorkflowAuditUnavailable,
  agentExecutor,
  createTerminalLatch,
  createWorkflowAudit,
  operationIdFor,
} from "../lib/workflowAudit.js";
import { UNSUPPORTED_DELIVERY_PROVIDERS, planDelivery } from "../lib/deliveryOutbox.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

// Records what would be appended; the real authority is covered by the integration tests.
function recordingStore({ fail = false } = {}) {
  const events = [];
  let sequence = 0;
  return {
    events,
    async appendAuditEvent(input) {
      if (fail) throw new Error("SQLITE_BUSY: database is locked /private/clinic.sqlite");
      const event = { ...input, eventId: `evt-${++sequence}`, sequence };
      events.push(event);
      return event;
    },
  };
}

test("17 unit AC1: a run carries a server runId, the stable agent executor and a separate initiator; tool operation ids are stable", async () => {
  const dataStore = recordingStore();
  const executor = agentExecutor("north");
  assert.deepEqual(executor, { type: "system", id: AGENT_EXECUTOR_ID, clinicId: "north", role: "service" });
  const workflow = createWorkflowAudit({ dataStore, executor });
  const run = await workflow.startRun({ initiator: staff, source: "chat", causationId: "turn-event-1" });
  assert.match(run.runId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(run.initiator, staff);
  assert.deepEqual(run.executor, executor);
  const [start] = dataStore.events;
  assert.equal(start.action, WORKFLOW_ACTIONS.runStart);
  assert.deepEqual(start.actor, executor, "the executor, not the requester, is the acting principal");
  assert.deepEqual(start.initiator, staff);
  assert.equal(start.runId, run.runId);
  assert.equal(start.causationId, "turn-event-1");
  assert.deepEqual(start.metadata, { source: "chat" });

  // The same model tool call maps to the same operation id (retry dedupe); others never collide.
  assert.equal(operationIdFor(run.runId, "call_1"), operationIdFor(run.runId, "call_1"));
  assert.notEqual(operationIdFor(run.runId, "call_1"), operationIdFor(run.runId, "call_2"));
  assert.notEqual(operationIdFor(run.runId, "call_1"), operationIdFor("another-run", "call_1"));
  assert.match(operationIdFor(run.runId, "call with spaces/../and junk"), /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

  const operation = await workflow.toolStart(run, { tool: "find_patient", toolCallId: "call_1" });
  const toolStart = dataStore.events.at(-1);
  assert.equal(toolStart.action, WORKFLOW_ACTIONS.toolStart);
  assert.equal(toolStart.requestId, operation.operationId);
  assert.equal(toolStart.causationId, start.eventId);
  assert.deepEqual(toolStart.metadata, { source: "chat", tool: "find_patient" });

  // Untrusted actor shapes are refused before anything is written.
  await assert.rejects(workflow.startRun({ initiator: { ...staff, admin: true }, source: "chat" }));
  await assert.rejects(workflow.startRun({ initiator: staff, source: "free text" }));
  assert.equal(dataStore.events.length, 2);
});

test("17 unit AC3: terminal latch settles a proposal exactly once and refuses unknown terminal states", () => {
  assert.deepEqual(TERMINAL_STATES, ["approved", "rejected", "expired", "cancelled", "failed"]);
  const latch = createTerminalLatch();
  assert.equal(latch.state, null);
  assert.equal(latch.settle("expired"), true);
  assert.equal(latch.settle("approved"), false, "an approval that loses the race to expiry cannot also settle");
  assert.equal(latch.settle("expired"), false);
  assert.equal(latch.state, "expired");
  assert.throws(() => createTerminalLatch().settle("maybe"), /terminal/);
});

test("17 unit AC2: workflow metadata vocabulary is closed and never carries free text", () => {
  const accepted = validateMetadata({
    tool: "upsert_patient", terminal: "approved", delivery: "partial", channel: "synthetic", attempt: 2,
    reason: "restart", source: "chat", deliveredCount: 1, failedCount: 1, checkpointSequence: 40,
  });
  assert.equal(accepted.tool, "upsert_patient");
  assert.equal(accepted.delivery, "partial");
  for (const metadata of [
    { tool: "bash" }, { terminal: "maybe" }, { delivery: "sent to ari@example.test" }, { channel: "smtp://relay" },
    { attempt: -1 }, { reason: "TypeError: cannot read secrets" },
  ]) assert.throws(() => validateMetadata(metadata), /metadata/, JSON.stringify(metadata));
});

test("17 unit AC1: disclosure commits the actual bounded scope before returning data and withholds data on audit outage", async () => {
  const dataStore = recordingStore();
  const workflow = createWorkflowAudit({ dataStore, executor: agentExecutor(null) });
  const run = await workflow.startRun({ initiator: staff, source: "chat" });
  const operation = await workflow.toolStart(run, { tool: "list_patients", toolCallId: "call_list" });
  const order = [];
  const ids = Array.from({ length: 120 }, (_, index) => `p-${index}`);
  const value = await workflow.disclose(run, operation, {
    collection: "patients",
    read: async () => { order.push("read"); return ids.map((id) => ({ id, name: "Synthetic" })); },
    idsOf: (rows) => rows.map((row) => row.id),
    after: () => order.push("committed"),
  });
  assert.equal(value.length, 120);
  assert.deepEqual(order, ["read", "committed"]);
  const disclosure = dataStore.events.at(-1);
  assert.equal(disclosure.action, WORKFLOW_ACTIONS.toolResult);
  assert.equal(disclosure.causationId, operation.startEventId);
  assert.deepEqual({ ...disclosure.scope, recordIds: disclosure.scope.recordIds.length }, { collection: "patients", recordIds: 100, count: 120, truncated: true });
  assert.deepEqual(disclosure.metadata, { source: "chat", tool: "list_patients", returnedCount: 120 });

  const broken = createWorkflowAudit({ dataStore: recordingStore({ fail: true }), executor: agentExecutor(null) });
  const leaked = [];
  await assert.rejects(
    broken.disclose(run, operation, { collection: "patients", read: async () => [{ id: "p-1", name: "Secret" }], idsOf: (rows) => rows.map((r) => r.id), after: (rows) => leaked.push(rows) }),
    (error) => error instanceof WorkflowAuditUnavailable && error.message === "Audit storage unavailable" && !/sqlite|private/i.test(error.message),
  );
  assert.deepEqual(leaked, []);
});

test("17 unit AC3: delivery planning retries only unresolved recipients and never reports unknown as delivered", () => {
  const intent = { recipientIds: ["r-1", "r-2", "r-3"] };
  assert.deepEqual(planDelivery({ intent, attempts: [], outcomes: [] }), { status: "pending", delivered: [], remaining: ["r-1", "r-2", "r-3"], unknownAttempts: [], openAttempts: [], nextAttempt: 1 });
  const partial = planDelivery({
    intent,
    attempts: [{ attempt: 1 }],
    outcomes: [{ attempt: 1, delivery: "partial", deliveredIds: ["r-1"] }],
  });
  assert.deepEqual(partial, { status: "partial", delivered: ["r-1"], remaining: ["r-2", "r-3"], unknownAttempts: [], openAttempts: [], nextAttempt: 2 });
  const crashed = planDelivery({ intent, attempts: [{ attempt: 1 }, { attempt: 2 }], outcomes: [{ attempt: 1, delivery: "partial", deliveredIds: ["r-1"] }] });
  assert.equal(crashed.status, "unknown", "an attempt without an outcome is unknown, never delivered");
  assert.deepEqual(crashed.unknownAttempts, [2]);
  assert.deepEqual(crashed.delivered, ["r-1"]);
  const done = planDelivery({ intent, attempts: [{ attempt: 1 }], outcomes: [{ attempt: 1, delivery: "delivered", deliveredIds: ["r-1", "r-2", "r-3"] }] });
  assert.equal(done.status, "delivered");
  assert.deepEqual(done.remaining, []);
  // This deployment wires no external transport: the inventory says so explicitly.
  assert.deepEqual(UNSUPPORTED_DELIVERY_PROVIDERS.map(({ channel }) => channel).sort(), ["email", "fax", "sms", "web"]);
  for (const provider of UNSUPPORTED_DELIVERY_PROVIDERS) assert.equal(provider.supported, false);
});
