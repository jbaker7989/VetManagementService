// #56 MA-14: agent-to-agent hand-offs. One deterministic gate decides every hop, and code (never a model) carries the
// hop context:
//   - allowlist: an agent may call only the callees its registry definition lists (lib/agents/registry.js);
//   - depth: a route or the job worker (depth 0) calls the first agent (depth 1), which may call one more (depth 2);
//   - cycles: a callee already on the chain is refused, even when every pair on the way is allowed (A -> B -> A);
//   - attribution: the root's trusted initiator and run id are copied into every hop, and the initiator must be allowed
//     to use each callee, so a callee never acts with more permission than the person (or service) who started the run;
//   - limits: each hop runs under its callee's own timeout, capped by the run deadline, and the whole chain shares the
//     root agent's budget meter (lib/agents/budget.js). #59 MA-17 adds usage accounting on top.
// Every refusal is audited (agent.handoff_refused: closed-vocabulary codes, no content) and sends nothing. Every hop is
// logged in agent_messages (lib/agentMessages.js) with its parent message id and depth BEFORE the callee sees it, and
// the callee's answer or failure is logged BEFORE the caller sees it. If a log write fails, the hop stops with no result.
import { agentRegistry } from "./registry.js";
import { createBudgetMeter } from "./budget.js";
import { SPECIALIST_DEFAULT_TIMEOUT_MS } from "./specialistSession.js";
import { isToken, normalizeActor } from "../auditEvents.js";

export const MAX_HANDOFF_DEPTH = 2;
// Code participants that may start a chain (lib/auditEvents.js METADATA_PARTICIPANTS): the Ask Rx route, the job worker.
export const ROOT_CALLERS = Object.freeze(["ask-rx", "workflow"]);
export const HANDOFF_REASONS = Object.freeze(["invalid", "unknown_agent", "clinic_mismatch", "cycle", "pair_not_allowed",
  "depth_exceeded", "initiator_not_permitted", "agent_off", "budget_exhausted", "cancelled"]);
const ABORT_GRACE_MS = 2000;

export class HandoffRefused extends Error {
  constructor(reason) { super(`Agent hand-off refused (${reason})`); this.name = "HandoffRefused"; this.code = "HANDOFF_REFUSED"; this.reason = reason; }
}
// reason: timeout | budget_exceeded | agent_error | log_unavailable. cause holds the callee's own error, if any.
export class HandoffFailed extends Error {
  constructor(reason, { cause, logged = false } = {}) {
    super(`Agent hand-off failed (${reason})`, cause ? { cause } : undefined);
    this.name = "HandoffFailed"; this.code = "HANDOFF_FAILED"; this.reason = reason; this.logged = logged;
  }
}

const known = (registry, id) => typeof id === "string" && registry.ids.includes(id);

// Whether the run's original initiator may use this agent at all. Staff and services must have a valid actor ID.
// Staff: their role must be one of the agent's roles.
// The workflow service: only event-triggered agents (those with triggers), never a staff-only specialist such as Rx.
// Anonymous: only single-user local development, without a clinic identity (as lib/rxAgent.js canConsultRx).
// A clinic-bound engine fails closed: the initiator must carry exactly that clinic (absent or empty is refused).
const clinicMatches = (initiator, clinicId) => !clinicId || initiator.clinicId === clinicId;

export function initiatorMayUse(initiator, definition, { clinicId = null } = {}) {
  if (!initiator || typeof initiator !== "object" || !definition) return false;
  if (!clinicMatches(initiator, clinicId)) return false;
  if (initiator.type === "anonymous") return !clinicId;
  if (!isToken(initiator.id)) return false;
  if (initiator.type === "staff") return definition.roles.includes(initiator.role);
  if (initiator.type === "system") return initiator.role === "service" && definition.triggers.length > 0;
  return false;
}

// Pure decision for one hop from envelope.caller to callee. envelope: { caller, chain, depth, initiator, runId }.
// Check order: malformed context, unknown agents, tenant, cycle, allowlist, depth, then the initiator's permission.
export function authorizeHandoff({ registry = agentRegistry, envelope, callee, clinicId = null }) {
  const refuse = (reason) => ({ ok: false, reason });
  const { caller, chain, depth, initiator, runId } = envelope ?? {};
  if (!Number.isInteger(depth) || depth < 0 || depth > MAX_HANDOFF_DEPTH || !Array.isArray(chain) || chain.length !== depth + 1
    || chain.at(-1) !== caller || typeof runId !== "string" || !runId || !initiator) return refuse("invalid");
  const root = depth === 0;
  if (root ? !ROOT_CALLERS.includes(caller) : !known(registry, caller)) return refuse(root ? "invalid" : "unknown_agent");
  if (!known(registry, callee)) return refuse("unknown_agent");
  if (!clinicMatches(initiator, clinicId)) return refuse("clinic_mismatch");
  if (chain.includes(callee)) return refuse("cycle");
  if (!root && !registry.get(caller).callees.includes(callee)) return refuse("pair_not_allowed");
  if (depth + 1 > MAX_HANDOFF_DEPTH) return refuse("depth_exceeded");
  if (!initiatorMayUse(initiator, registry.get(callee), { clinicId })) return refuse("initiator_not_permitted");
  return { ok: true, depth: depth + 1 };
}

// The hop's own timeout: the callee's registry timeout (or the specialist default), never past the run deadline.
export function hopTimeoutMs({ definition, deadline, now }) {
  const own = definition?.timeoutMs ?? SPECIALIST_DEFAULT_TIMEOUT_MS;
  return Math.max(0, Math.min(own, deadline - now));
}

// Whether the run has anything left to start another hop with.
export function budgetDecision({ meter, deadline, now }) {
  return meter.exceeded || deadline - now <= 0 ? { ok: false, reason: "budget_exhausted" } : { ok: true };
}

// store: appendAgentMessage + appendAuditEvent. isEnabled(agentId, envelope): the MA-16 per-clinic switch, checked for callees
// (a switched-off agent cannot be reached by a hand-off either). hop's failureContent(callee, reason) replaces the logged
// error text of that one hop (the job worker keeps its existing wording); deeper hops always use FAILURE_TEXT.
export function createHandoffs({ store, registry = agentRegistry, executor, clinicId = null, now = Date.now, isEnabled = null } = {}) {
  const issued = new WeakSet();
  const issue = (fields) => {
    const envelope = Object.freeze({ ...fields, chain: Object.freeze([...fields.chain]) });
    issued.add(envelope);
    return envelope;
  };

  // Codes and counts only; the initiator is attached only when it belongs to this clinic (the audit layer refuses others).
  async function refused(envelope, callee, reason, depth, effectiveClinicId) {
    const sameClinic = !!envelope?.initiator && clinicMatches(envelope.initiator, effectiveClinicId);
    const participant = (id) => (typeof id === "string" && (known(registry, id) || ROOT_CALLERS.includes(id)) ? id : undefined);
    const metadata = { reason, ...(Number.isInteger(depth) ? { depth } : {}) };
    if (participant(envelope?.caller)) metadata.fromAgent = envelope.caller;
    if (participant(callee)) metadata.toAgent = callee;
    await store.appendAuditEvent({
      action: "agent.handoff_refused", outcome: "denied", actor: executor,
      ...(envelope?.initiator && sameClinic ? { initiator: envelope.initiator } : {}),
      ...(typeof envelope?.runId === "string" && envelope.runId ? { runId: envelope.runId } : {}),
      target: participant(callee) ? { type: "agent", id: callee } : { type: "agent" }, metadata,
    });
    throw new HandoffRefused(reason);
  }

  // A chain starts at a code participant. The root agent's registry budget and timeout are the run's budget and deadline.
  function root({ caller, agentId, runId, conversationId, initiator }) {
    if (!ROOT_CALLERS.includes(caller)) throw new TypeError(`Hand-off root caller must be one of ${ROOT_CALLERS.join(", ")}`);
    if (!initiator || typeof initiator !== "object") throw new TypeError("Hand-off root requires the trusted initiator");
    // A frozen snapshot of the trusted identity fields: the caller keeps its own object, so mutating it later (role,
    // clinic, type) cannot change any hop's authorization or attribution. Unknown or malformed fields are refused.
    let identity;
    try { identity = normalizeActor(initiator, "initiator"); } catch { throw new TypeError("Hand-off root requires a valid trusted initiator"); }
    const snapshot = Object.freeze({ type: identity.type, id: identity.id, clinicId: identity.clinicId, role: identity.role });
    if (typeof runId !== "string" || !runId || typeof conversationId !== "string" || !conversationId) throw new TypeError("Hand-off root requires a run and conversation");
    const definition = registry.get(agentId);
    const deadline = now() + (definition.timeoutMs ?? SPECIALIST_DEFAULT_TIMEOUT_MS);
    return issue({ caller, chain: [caller], depth: 0, initiator: snapshot, runId, conversationId, parentMessageId: null, deadline, meter: createBudgetMeter(definition.budget) });
  }

  // run({ agentId, prompt, envelope, signal, meter, handoff }) runs the callee and resolves to its text. handoff(callee,
  // content) lets that callee make the next hop through this same gate. Resolves to { text, requestMessageId, responseMessageId }.
  async function hop(envelope, { callee, content, run, failureContent }) {
    // The authority's binding still applies when the caller's configuration is missing or stale.
    const effectiveClinicId = (await store.getClinicBinding?.())?.authorityClinicId ?? clinicId;
    // Only issued envelopes carry trusted attribution for the refusal audit.
    if (!issued.has(envelope)) return refused(null, callee, "invalid", undefined, effectiveClinicId);
    const refuse = (reason, depth) => refused(envelope, callee, reason, depth, effectiveClinicId);
    const decision = authorizeHandoff({ registry, envelope, callee, clinicId: effectiveClinicId });
    if (!decision.ok) return refuse(decision.reason, envelope.depth + 1);
    if (isEnabled && !(await isEnabled(callee, envelope))) return refuse("agent_off", decision.depth);
    const budget = budgetDecision({ meter: envelope.meter, deadline: envelope.deadline, now: now() });
    if (!budget.ok) return refuse(budget.reason, decision.depth);

    const { conversationId, runId, initiator, caller } = envelope;
    const depth = decision.depth;
    const log = async (fields) => {
      try { return await store.appendAgentMessage({ conversationId, runId, initiator, depth, ...fields }, { actor: executor }); }
      catch (error) { throw new HandoffFailed("log_unavailable", { cause: error }); }
    };
    const request = await log({ fromAgent: caller, toAgent: callee, kind: "request", content, parentMessageId: envelope.parentMessageId });
    const child = issue({ ...envelope, caller: callee, chain: [...envelope.chain, callee], depth, parentMessageId: request.messageId });
    const reply = (kind, text) => log({ fromAgent: callee, toAgent: caller, kind, content: text, parentMessageId: request.messageId });

    const controller = new AbortController();
    const timeoutMs = hopTimeoutMs({ definition: registry.get(callee), deadline: envelope.deadline, now: now() });
    let timer;
    let text;
    let failure = null;
    let closed = false; // once this hop has an outcome, a callee still running can never start another hop from it
    const work = (async () => run({
      agentId: callee, prompt: content, envelope: child, signal: controller.signal, meter: envelope.meter,
      handoff: (next, nextContent) => (closed ? refused(child, next, "cancelled", depth + 1, effectiveClinicId)
        : hop(child, { callee: next, content: nextContent, run })), // deeper hops log the fixed texts
    }))();
    try {
      text = await Promise.race([work, new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new HandoffFailed("timeout")); }, timeoutMs);
      })]);
      if (envelope.meter.exceeded) failure = new HandoffFailed("budget_exceeded");
      else if (typeof text !== "string") failure = new HandoffFailed("agent_error");
    } catch (error) {
      // A log failure anywhere below stops the whole chain as it is. This hop's own timer gives "timeout"; a failure the
      // callee let through (including a deeper hop's logged timeout) fails this hop as over budget or as an agent error.
      const ownTimeout = error instanceof HandoffFailed && error.reason === "timeout" && !error.logged;
      failure = (error instanceof HandoffFailed && error.reason === "log_unavailable") || ownTimeout ? error
        : envelope.meter.exceeded ? new HandoffFailed("budget_exceeded", { cause: error })
        : new HandoffFailed("agent_error", { cause: error });
    } finally {
      clearTimeout(timer);
      closed = true;
    }
    if (failure) {
      controller.abort();
      // A callee still running after a timeout is given a short grace to stop; its late answer is never logged or returned.
      if (failure.reason === "timeout") await Promise.race([work.catch(() => {}), new Promise((resolve) => { setTimeout(resolve, ABORT_GRACE_MS).unref(); })]);
      if (failure.reason === "log_unavailable") throw failure;
      await reply("error", failureContent?.(callee, failure.reason) ?? FAILURE_TEXT[failure.reason](callee));
      failure.logged = true;
      throw failure;
    }
    const response = await reply("response", text);
    return { text, requestMessageId: request.messageId, responseMessageId: response.messageId, depth };
  }

  return { root, hop, isEnvelope: (value) => issued.has(value) };
}

// Fixed server text for the logged error row; model or provider error text never reaches the permanent log.
const FAILURE_TEXT = Object.freeze({
  timeout: (callee) => `The ${callee} hand-off timed out.`,
  budget_exceeded: (callee) => `The ${callee} agent exceeded the run budget.`,
  agent_error: (callee) => `The ${callee} agent failed.`,
});
