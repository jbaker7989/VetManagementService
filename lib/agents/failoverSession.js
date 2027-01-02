// #214 HA-10: model failover inside one pi-coding-agent session. installFailover() replaces session.prompt with a run
// through the provider pool (lib/agents/providerPool.js). Each attempt:
//   - restarts the turn: the message history goes back to what it was before this prompt, so a failover never continues
//     a half-finished stream (pending approvals and the one-turn lock make a restart safe: nothing is saved unapproved);
//   - points the session at the candidate model;
//   - fails over on a stall (no model event for VET_AGENT_STALL_TIMEOUT_MS while no tool runs; a tool waiting for staff
//     approval never counts) or on a provider error that the pool classifies as failover-worthy.
// Once a write tool ran in an attempt the failure is final: the turn is never repeated on another model, so a
// proposal cannot be made twice. A final or non-failover failure returns normally and the caller's own stop-reason
// check reports it, as before; only "no model can serve" throws (ProviderUnavailableError).
// session.servedModel is the { provider, id } that served the last prompt (null when none did), for audit metadata.
import { positiveIntEnv } from "../envConfig.js";
import { applyModel, sameModel } from "../agentModel.js";
import { TOOL_ALLOWLIST } from "./tools.js";
import { agentRegistry } from "./registry.js";
import { FAILOVER_REASONS, ProviderAttemptError, classifyProviderFailure } from "./providerPool.js";

export const DEFAULT_STALL_TIMEOUT_MS = 30_000;
const ABORT_WAIT_MS = 2000;
const DIRECT = Symbol("vet.directPrompt");
const FAILOVER = new Set(FAILOVER_REASONS);

export function stallTimeoutMs(env = process.env) {
  return positiveIntEnv(env, "VET_AGENT_STALL_TIMEOUT_MS", DEFAULT_STALL_TIMEOUT_MS, { min: 100, max: 10 * 60 * 1000 });
}

// Unknown tools count as writes: the safe side.
const isWrite = (name) => TOOL_ALLOWLIST[name]?.access !== "read";
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

export function installFailover(session, { pool, agentId, env = process.env, stallMs = stallTimeoutMs(env), deadline = () => null }) {
  // No configured model at all: in development pi's own default model and credentials apply, as before #214 (with one
  // warning). In production the wrapper stays, and the pool refuses every turn (PROVIDER_UNAVAILABLE, reason no_model),
  // so an unevaluated runtime default can never serve (#214 N3).
  if (!pool.models.length && pool.mode !== "production") {
    pool.warnDefaultModel?.();
    return session;
  }
  const direct = session[DIRECT] ?? session.prompt.bind(session);
  session[DIRECT] = direct;
  // pi's own transient retry would hold a failing provider for its whole backoff; where another model can serve, the
  // pool fails over instead. Cancelled per retry (never through setAutoRetryEnabled, which writes pi's settings file).
  // #163: draft agents keep pi's own retry, as before they had evidence; the pool still fails over between evaluated models.
  const cancelRetries = pool.models.length > 1 && !["none", "specialist"].includes(agentRegistry.get(agentId).evalSuite);
  session.servedModel = null;

  async function attempt(model, text, options, before, context) {
    const { index } = context ?? {};
    if (index > 0 && before) session.agent.state.messages = before.slice();
    if (!sameModel(session.model, model)) await applyModel(session, model, env);
    let last = null;
    // #186 OBS-01: the provider's own usage reports, summed over this attempt's assistant messages. Cost stays
    // unmeasured unless every report carried one.
    let usage = null;
    const addUsage = (report) => {
      if (!report || typeof report !== "object") return;
      const tokens = Number.isFinite(report.totalTokens) ? report.totalTokens : 0;
      const cost = Number.isFinite(report.cost?.total) ? report.cost.total : null;
      usage = usage === null ? { totalTokens: tokens, cost: cost === null ? null : { total: cost } }
        : { totalTokens: usage.totalTokens + tokens, cost: usage.cost && cost !== null ? { total: usage.cost.total + cost } : null };
      if (context) context.usage = usage;
    };
    let writeRan = false;
    let toolsRunning = 0;
    let timer;
    let stalled;
    const stall = new Promise((resolve) => { stalled = resolve; });
    const arm = () => {
      clearTimeout(timer);
      if (toolsRunning === 0) timer = setTimeout(() => stalled(true), stallMs);
    };
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "tool_execution_start") { toolsRunning += 1; if (isWrite(event.toolName)) writeRan = true; }
      else if (event.type === "tool_execution_end") toolsRunning = Math.max(0, toolsRunning - 1);
      else if (event.type === "message_end" && event.message?.role === "assistant") { last = event.message; addUsage(event.message.usage); }
      // The retry's abort controller exists only after this event returns.
      else if (event.type === "auto_retry_start" && cancelRetries) queueMicrotask(() => session.abortRetry?.());
      arm();
    });
    arm();
    const running = Promise.resolve().then(() => direct(text, options));
    let timedOut = false;
    try {
      timedOut = (await Promise.race([running.then(() => false), stall])) === true;
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
    if (timedOut) {
      // Stop the stuck request before another model uses this session; disposal still stops it if abort hangs.
      await Promise.race([(async () => session.abort?.())().catch(() => {}), sleep(ABORT_WAIT_MS)]);
      await Promise.race([running.catch(() => {}), sleep(ABORT_WAIT_MS)]);
      throw new ProviderAttemptError("timeout", { final: writeRan });
    }
    if (last?.stopReason === "error") {
      const reason = classifyProviderFailure(last.errorMessage);
      throw new ProviderAttemptError(reason, { final: writeRan || !FAILOVER.has(reason) });
    }
    return model;
  }

  session.prompt = async (text, options) => {
    const before = session.agent?.state?.messages?.slice?.();
    session.servedModel = null;
    try {
      session.servedModel = await pool.run(agentId, (model, context) => attempt(model, text, options, before, context), { deadline: deadline() });
    } catch (error) {
      // A recorded, final attempt failure: the caller's stop-reason check reports it (model failed), as before.
      if (error instanceof ProviderAttemptError) return;
      // Nothing served: the failed attempts do not stay in the conversation the next turn sends.
      if (before && session.agent?.state) session.agent.state.messages = before.slice();
      throw error;
    }
  };
  return session;
}

// The eval harness measures one explicitly chosen model, so its sessions call the model directly.
export function removeFailover(session) {
  if (session[DIRECT]) session.prompt = session[DIRECT];
  return session;
}
