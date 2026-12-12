// #17 workflow audit service: durable, causally linked evidence for agent turns, standalone MCP
// connections and their tool calls, approval proposals and terminal decisions, plus restart recovery.
//
// Every event is appended through the cycle-1 durable boundary (dataStore.appendAuditEvent), so it
// shares the versioned envelope, clinic binding checks and (requestId, action) idempotency:
//   run         requestId = runId           workflow.run_start / workflow.run_end
//   tool call   requestId = operationId     workflow.tool_start / workflow.tool_result
//   proposal    requestId = proposalId      workflow.proposal / workflow.proposal_terminal
// A retried step with the same IDs returns the earlier event; a second, different terminal for
// the same proposal conflicts instead of being recorded, so each proposal settles durably once.
// The acting principal is the configured executor (a stable system principal for agent sessions,
// the configured integration for MCP); initiator and reviewer are carried separately and are always
// trusted server context. Metadata stays within the closed vocabulary in lib/auditEvents.js.
import crypto from "node:crypto";
import { METADATA_SOURCES, METADATA_TOOLS, boundedScope, isToken, normalizeActor } from "./auditEvents.js";

export const AGENT_EXECUTOR_ID = "agent";
export const TERMINAL_STATES = Object.freeze(["approved", "rejected", "expired", "cancelled", "failed"]);
export const WORKFLOW_ACTIONS = Object.freeze({
  runStart: "workflow.run_start",
  runEnd: "workflow.run_end",
  toolStart: "workflow.tool_start",
  toolResult: "workflow.tool_result",
  proposal: "workflow.proposal",
  proposalTerminal: "workflow.proposal_terminal",
  recovery: "workflow.recovery",
});
const TERMINAL_OUTCOME = Object.freeze({ approved: "success", rejected: "denied", expired: "failure", cancelled: "failure", failed: "failure" });
const SCAN_CHUNK = 1000;
const MAX_RECOVERY_SCAN = 100_000;

// Thrown instead of returning protected data when evidence could not be committed. Its message is
// fixed: storage paths and driver errors never reach a model, MCP client or HTTP response.
export class WorkflowAuditUnavailable extends Error {
  constructor(options) {
    super("Audit storage unavailable", options);
    this.name = "WorkflowAuditUnavailable";
    this.code = "AUDIT_UNAVAILABLE";
    this.status = 503;
    this.expose = true;
  }
}

// The stable system principal that executes agent-session operations on behalf of an initiator.
export function agentExecutor(clinicId = null) {
  return Object.freeze({ type: "system", id: AGENT_EXECUTOR_ID, clinicId: clinicId ?? null, role: "service" });
}

// Stable child-operation ID for one model tool call: the same call retried maps to the same ID,
// whatever characters the model provider used in its tool-call identifier.
export function operationIdFor(runId, key) {
  return `${runId}.${crypto.createHash("sha256").update(`${runId}\u0000${key}`).digest("hex").slice(0, 24)}`;
}

// Closed-code reason for a failure; raw messages are never recorded or returned.
export function reasonFor(error) {
  if (error instanceof WorkflowAuditUnavailable || error?.code === "AUDIT_UNAVAILABLE") return "audit_unavailable";
  if (error?.code === "REQUEST_CONFLICT" || error?.status === 409) return "conflict";
  if (error?.code === "AUDIT_CLINIC_MISMATCH") return "clinic_mismatch";
  if (error?.status >= 400 && error?.status < 500) return "invalid_request";
  if (error?.code === "STORAGE_UNAVAILABLE" || error?.status === 503) return "storage_unavailable";
  return "error";
}

// A proposal settles exactly once: whichever of approve/reject/expire/cancel/fail arrives first wins.
export function createTerminalLatch() {
  let state = null;
  return {
    get state() { return state; },
    settle(terminal) {
      if (!TERMINAL_STATES.includes(terminal)) throw new Error("Unknown terminal state");
      if (state !== null) return false;
      state = terminal;
      return true;
    },
  };
}

const checkSource = (source) => {
  if (!METADATA_SOURCES.includes(source)) throw new TypeError("Invalid workflow source");
  return source;
};
const checkTool = (tool) => {
  if (!METADATA_TOOLS.includes(tool)) throw new TypeError("Invalid workflow tool");
  return tool;
};
const optional = (key, value) => (value === undefined || value === null ? {} : { [key]: value });

export function createWorkflowAudit({ dataStore, executor, beforeAppend = async () => {}, diagnostics = () => {} } = {}) {
  const defaultExecutor = normalizeActor(executor ?? agentExecutor(null));
  const activeRuns = new Set();
  const counters = new Map();

  async function append(input) {
    try {
      await beforeAppend();
      if (typeof dataStore?.appendAuditEvent !== "function") throw new Error("no audit boundary");
      return await dataStore.appendAuditEvent(input);
    } catch (error) {
      if (error?.code === "REQUEST_CONFLICT") throw error;
      diagnostics(`workflow audit: ${input.action} not recorded (${reasonFor(error)})`);
      throw new WorkflowAuditUnavailable({ cause: error });
    }
  }

  async function startRun({ initiator, source, causationId, executor: runExecutor, runId = crypto.randomUUID() } = {}) {
    const trustedInitiator = normalizeActor(initiator, "initiator");
    const actor = runExecutor ? normalizeActor(runExecutor) : defaultExecutor;
    checkSource(source);
    if (!isToken(runId) || (causationId !== undefined && causationId !== null && !isToken(causationId))) throw new TypeError("Invalid workflow run");
    const event = await append({
      action: WORKFLOW_ACTIONS.runStart, outcome: "success", actor, initiator: trustedInitiator,
      target: { type: "workflow_run", id: runId }, runId, requestId: runId, ...optional("causationId", causationId),
      metadata: { source },
    });
    activeRuns.add(runId);
    counters.set(runId, 0);
    return Object.freeze({ runId, initiator: trustedInitiator, executor: actor, source, startEventId: event.eventId });
  }

  async function endRun(run, { outcome = "success", reason, toolCount } = {}) {
    try {
      return await append({
        action: WORKFLOW_ACTIONS.runEnd, outcome, actor: run.executor, initiator: run.initiator,
        target: { type: "workflow_run", id: run.runId }, runId: run.runId, requestId: run.runId, causationId: run.startEventId,
        metadata: { source: run.source, ...optional("reason", reason), ...optional("toolCount", toolCount) },
      });
    } finally {
      activeRuns.delete(run.runId);
      counters.delete(run.runId);
    }
  }

  async function toolStart(run, { tool, toolCallId } = {}) {
    checkTool(tool);
    const next = (counters.get(run.runId) ?? 0) + 1;
    counters.set(run.runId, next);
    const operationId = typeof toolCallId === "string" && toolCallId ? operationIdFor(run.runId, toolCallId) : `${run.runId}.op${next}`;
    const event = await append({
      action: WORKFLOW_ACTIONS.toolStart, outcome: "success", actor: run.executor, initiator: run.initiator,
      target: { type: "tool_call", id: operationId }, runId: run.runId, requestId: operationId, causationId: run.startEventId,
      metadata: { source: run.source, tool },
    });
    return Object.freeze({ operationId, tool, startEventId: event.eventId });
  }

  function toolOutcome(run, operation, { outcome = "success", reason, scope, metadata = {} } = {}) {
    return append({
      action: WORKFLOW_ACTIONS.toolResult, outcome, actor: run.executor, initiator: run.initiator,
      target: { type: "tool_call", id: operation.operationId }, ...optional("scope", scope),
      runId: run.runId, requestId: operation.operationId, causationId: operation.startEventId,
      metadata: { source: run.source, tool: operation.tool, ...metadata, ...optional("reason", reason) },
    });
  }

  // Reads protected data, commits the ACTUAL returned scope, and only then hands the value back.
  // A failed read is recorded as a failure; a failed commit discloses nothing.
  async function disclose(run, operation, { collection, read, idsOf, after, metadata = {} }) {
    let value;
    try {
      value = await read();
    } catch (error) {
      await toolOutcome(run, operation, { outcome: "failure", reason: reasonFor(error) }).then(
        () => { if (error && typeof error === "object") error.workflowOutcomeRecorded = true; }, () => {});
      throw error;
    }
    const ids = idsOf(value).filter((id) => typeof id === "string");
    await toolOutcome(run, operation, { scope: boundedScope(ids, { collection }), metadata: { returnedCount: ids.length, ...metadata } });
    await after?.(value);
    return value;
  }

  function proposal({ run, operation, proposalId, tool, fields = [], source, initiator }) {
    return append({
      action: WORKFLOW_ACTIONS.proposal, outcome: "success", actor: run?.executor ?? defaultExecutor,
      ...optional("initiator", run?.initiator ?? initiator), target: { type: "approval_action", id: proposalId },
      ...optional("runId", run?.runId), requestId: proposalId, ...optional("causationId", operation?.startEventId),
      metadata: { source: checkSource(run?.source ?? source ?? "unknown"), tool: checkTool(tool), fields, fieldCount: fields.length },
    });
  }

  function proposalTerminal({ runId, proposalId, terminal, reason, causationId, actor, initiator, reviewer, source = "unknown" }) {
    if (!TERMINAL_STATES.includes(terminal)) throw new TypeError("Unknown terminal state");
    return append({
      action: WORKFLOW_ACTIONS.proposalTerminal, outcome: TERMINAL_OUTCOME[terminal], actor: actor ?? defaultExecutor,
      ...optional("initiator", initiator), ...optional("reviewer", reviewer), target: { type: "approval_action", id: proposalId },
      ...optional("runId", runId), requestId: proposalId, ...optional("causationId", causationId),
      metadata: { source: checkSource(source), terminal, ...optional("reason", reason) },
    });
  }

  return {
    executor: defaultExecutor,
    append, startRun, endRun, toolStart, toolOutcome, disclose, proposal, proposalTerminal,
    isActiveRun: (runId) => activeRuns.has(runId),
  };
}

async function* scanAction(dataStore, action, afterSequence, upTo, budget) {
  let cursor = afterSequence;
  while (budget.remaining > 0) {
    const page = await dataStore.listAuditEvents({ afterSequence: cursor, limit: Math.min(SCAN_CHUNK, budget.remaining), action });
    for (const event of page) {
      if (event.sequence > upTo) return;
      budget.remaining -= 1;
      budget.scanned += 1;
      yield event;
    }
    if (page.length === 0) return;
    cursor = page.at(-1).sequence;
  }
}

// Closes runs and proposals that a previous process left open (the process died or was killed),
// as the configured recovery principal. Only sources owned by the calling process type are closed
// (e.g. chat/intake for the web server) so a concurrently running MCP process is never touched;
// runs/proposals still live in this process are skipped. Idempotent: a terminal that someone else
// already recorded conflicts and is not counted, and a checkpoint bounds every later scan.
export async function recoverInterruptedWorkflows({ dataStore, actor, sources = ["chat", "intake"], isLive = () => false, diagnostics = () => {} }) {
  const recovery = normalizeActor(actor);
  const health = await dataStore.getAuditHealth?.();
  if (health && health.status !== "ok") throw new WorkflowAuditUnavailable();
  const budget = { remaining: MAX_RECOVERY_SCAN, scanned: 0 };
  let watermark = health?.lastSequence ?? Number.MAX_SAFE_INTEGER;
  let checkpoint = 0;
  for await (const event of scanAction(dataStore, WORKFLOW_ACTIONS.recovery, 0, watermark, { remaining: MAX_RECOVERY_SCAN, scanned: 0 })) {
    checkpoint = Math.max(checkpoint, event.metadata?.checkpointSequence ?? 0);
  }
  const owned = (event) => sources.includes(event.metadata?.source);
  const openRuns = new Map();
  for await (const event of scanAction(dataStore, WORKFLOW_ACTIONS.runStart, checkpoint, watermark, budget)) if (owned(event)) openRuns.set(event.runId, event);
  for await (const event of scanAction(dataStore, WORKFLOW_ACTIONS.runEnd, checkpoint, watermark, budget)) openRuns.delete(event.runId);
  const openProposals = new Map();
  for await (const event of scanAction(dataStore, WORKFLOW_ACTIONS.proposal, checkpoint, watermark, budget)) if (owned(event)) openProposals.set(event.target.id, event);
  for await (const event of scanAction(dataStore, WORKFLOW_ACTIONS.proposalTerminal, checkpoint, watermark, budget)) openProposals.delete(event.target.id);
  const truncated = budget.remaining <= 0;
  if (truncated) watermark = checkpoint; // never advance past evidence that was not examined

  const settle = async (input) => {
    try {
      await dataStore.appendAuditEvent(input);
      return 1;
    } catch (error) {
      if (error?.code === "REQUEST_CONFLICT") return 0; // a terminal was recorded meanwhile
      throw error;
    }
  };
  // An approved change commits under `<proposalId>.apply` before its terminal is written. If the process
  // died in between, the change is real: the proposal is recovered as approved, never as cancelled.
  const committedChange = async (proposalId) => {
    const events = await dataStore.listAuditEvents({ requestId: `${proposalId}.apply`, limit: 10 });
    return events.find((event) => event.outcome === "success" && /^(patient|visit)\.(create|update)$/.test(event.action)) ?? null;
  };
  // Work skipped because it is still live must stay visible to later recoveries: the checkpoint never
  // passes the earliest skipped run start or proposal.
  let earliestSkipped = Infinity;
  const skip = (event) => { earliestSkipped = Math.min(earliestSkipped, event.sequence); };
  let closedProposals = 0;
  for (const [proposalId, event] of openProposals) {
    if (isLive({ proposalId, runId: event.runId })) { skip(event); continue; }
    const change = await committedChange(proposalId);
    if (change) {
      closedProposals += await settle({
        action: WORKFLOW_ACTIONS.proposalTerminal, outcome: TERMINAL_OUTCOME.approved, actor: recovery,
        ...optional("initiator", event.initiator), ...optional("reviewer", change.reviewer), target: { type: "approval_action", id: proposalId },
        ...optional("runId", event.runId), requestId: proposalId, causationId: change.causationId ?? change.eventId,
        metadata: { source: "recovery", terminal: "approved", reason: "restart" },
      });
      continue;
    }
    closedProposals += await settle({
      action: WORKFLOW_ACTIONS.proposalTerminal, outcome: TERMINAL_OUTCOME.cancelled, actor: recovery,
      ...optional("initiator", event.initiator), target: { type: "approval_action", id: proposalId },
      ...optional("runId", event.runId), requestId: proposalId, causationId: event.eventId,
      metadata: { source: "recovery", terminal: "cancelled", reason: "restart" },
    });
  }
  let closedRuns = 0;
  for (const [runId, event] of openRuns) {
    if (isLive({ runId })) { skip(event); continue; }
    closedRuns += await settle({
      action: WORKFLOW_ACTIONS.runEnd, outcome: "failure", actor: recovery, ...optional("initiator", event.initiator),
      target: { type: "workflow_run", id: runId }, runId, requestId: runId, causationId: event.eventId,
      metadata: { source: "recovery", reason: "restart" },
    });
  }
  if (Number.isFinite(earliestSkipped)) watermark = Math.max(checkpoint, Math.min(watermark, earliestSkipped - 1));
  await dataStore.appendAuditEvent({
    action: WORKFLOW_ACTIONS.recovery, outcome: truncated ? "failure" : "success", actor: recovery, target: { type: "workflow_recovery" },
    metadata: {
      source: "recovery", checkpointSequence: watermark === Number.MAX_SAFE_INTEGER ? 0 : watermark, scannedCount: budget.scanned,
      count: closedRuns + closedProposals, ...(truncated ? { reason: "error" } : {}),
    },
  });
  if (truncated) diagnostics("workflow recovery: scan budget exhausted; rerun recovery to continue");
  return { closedRuns, closedProposals, checkpointSequence: watermark, truncated };
}
