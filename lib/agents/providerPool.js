// #214 HA-10 (K1, K2): the model provider pool. Every agent model request goes through run(agentId, attempt), which
// tries the agent's candidates in configured order (lib/agentModel.js configuredModels) and fails over to the next on a
// timeout, a 5xx, a 429 or a connection error, never on a 4xx validation error or a model refusal.
//
// K2 eligibility: a model serves an agent only with a recorded, passing, live evaluation report for that agent's suite
// and that exact { provider, id }, bound to the current behaviour digest (clinical: lib/eval/clinicalReport.js; rx:
// lib/rx/enablement.js, #156; the draft agents, evalSuite "specialist": lib/eval/specialistReport.js, #163, per agent). That
// holds for failover too. An agent whose evalSuite is "none" uses only the first configured model and never fails over.
// Development mode may use an unevaluated first model for clinical and Rx (with one warning); production never does,
// and a draft agent never does in any mode (#163: an untested agent never reaches a clinic).
//
// Health is a per-provider circuit breaker: it opens after 5 consecutive failures, or when more than 50% of at least 10
// calls fail within 60 s; while open the provider is skipped and retried as half-open (one trial call) after a backoff
// of 15 s, doubling to 5 minutes; a successful trial closes it. Breaker state is per process: an availability hint, not
// a clinical decision, so it uses the process clock, not the database's.
//
// Logs and alerts carry agent ids, provider ids and closed reason codes only: never prompts, answers, provider error
// text or patient data. One all-down episode logs once and writes one agent_providers_down row to the alert outbox.
import { agentRegistry } from "./registry.js";
import { configuredModels } from "../agentModel.js";
import { embeddedMode } from "../startupChecks.js";
import { buildAlert } from "../archive/alerts.js";

export const PROVIDER_UNAVAILABLE_MESSAGE = "The assistant is unavailable right now; nothing was sent to a model.";
export const FAILOVER_REASONS = Object.freeze(["timeout", "server_error", "rate_limited", "connection"]);
const FAILOVER = new Set(FAILOVER_REASONS);

export class ProviderUnavailableError extends Error {
  constructor(reason = "unavailable") {
    super(PROVIDER_UNAVAILABLE_MESSAGE);
    this.name = "ProviderUnavailableError";
    this.code = "PROVIDER_UNAVAILABLE";
    this.expose = true;
    this.reason = reason; // closed code: not_evaluated | open_circuit | budget | one of FAILOVER_REASONS | unavailable
  }
}

// One failed attempt, classified. `final`: record it, but never try another model (a write tool already ran).
export class ProviderAttemptError extends Error {
  constructor(reason, { final = false } = {}) {
    super(`model request failed (${reason})`);
    this.name = "ProviderAttemptError";
    this.reason = reason;
    this.final = final;
  }
}

// Provider error text (pi's errorMessage, e.g. '503: {...}' or 'Connection error.: connect ECONNREFUSED') -> reason.
export function classifyProviderFailure(input) {
  const text = typeof input === "string" ? input : typeof input?.message === "string" ? input.message : "";
  if (!text) return "unknown";
  const status = /^\s*(\d{3})\b/.exec(text)?.[1] ?? /\b(?:status(?: code)?|HTTP)\s*(\d{3})\b/i.exec(text)?.[1];
  if (status === "429") return "rate_limited";
  if (status === "408") return "timeout";
  if (status?.startsWith("5")) return "server_error";
  if (/rate.?limit|too many requests/i.test(text)) return "rate_limited";
  if (/timed? ?out|timeout|ETIMEDOUT/i.test(text)) return "timeout";
  if (/connection error|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|socket hang up|fetch failed|network error|terminated/i.test(text)) return "connection";
  if (/overloaded|internal server error|bad gateway|service unavailable|gateway timeout/i.test(text)) return "server_error";
  if (status?.startsWith("4")) return "validation";
  if (/refus|content.?filter|safety system/i.test(text)) return "refusal";
  return "unknown";
}

export const BREAKER_DEFAULTS = Object.freeze({
  consecutiveFailures: 5, windowMs: 60_000, minCalls: 10, failureRate: 0.5, baseBackoffMs: 15_000, maxBackoffMs: 5 * 60_000,
});

// #231: every admitted call holds an attempt token, and only that token settles it. acquire() returns a frozen token
// ({ generation, trial }) or null; success(token), failure(token, why) and release(token) take it, return whether it
// changed the breaker, and throw a TypeError for anything acquire() did not issue (so a caller cannot forget it
// silently). A token settles once. The generation advances on every state change, so:
//   - only the current half-open trial's token closes, reopens or releases that trial;
//   - a completion admitted in an earlier generation (closed before the circuit opened, or an earlier trial) never
//     closes an open or half-open circuit, frees its trial or changes its backoff, and never counts toward a later
//     closed window (plan D2: its evidence predates the trial that proved recovery);
//   - while closed, a completion of the same closed generation counts toward the failure window as before.
export function createBreaker({ now = Date.now, ...overrides } = {}) {
  const options = { ...BREAKER_DEFAULTS, ...overrides };
  let state = "closed";
  let since = now();
  let reason = null;
  let consecutive = 0;
  let calls = []; // { at, failed } within the window
  let backoff = options.baseBackoffMs;
  let retryAt = 0;
  let generation = 0;
  let trial = null; // the token of the pending half-open trial
  const live = new WeakMap(); // issued token -> unsettled (true) or settled (false)
  const move = (next, why) => { if (next !== state) since = now(); state = next; reason = why; generation += 1; };
  const open = (why) => { move("open", why); retryAt = now() + backoff; trial = null; consecutive = 0; calls = []; };
  const record = (failed) => {
    const at = now();
    calls = calls.filter((call) => at - call.at < options.windowMs);
    calls.push({ at, failed });
  };
  const issue = (isTrial) => { const token = Object.freeze({ generation, trial: isTrial }); live.set(token, true); return token; };
  // Spends the token. Returns "trial" for the pending trial's own token, "current" for a closed attempt of the current
  // closed generation, and null when the completion is stale or already settled.
  const settle = (token, method) => {
    if (!live.has(token)) throw new TypeError(`breaker.${method}() needs the attempt token that acquire() returned`);
    if (!live.get(token)) return null;
    live.set(token, false);
    if (token.trial) return token === trial && state === "half-open" ? "trial" : null;
    return state === "closed" && token.generation === generation ? "current" : null;
  };
  return {
    // Whether a call may be made now (no side effect): used to list candidates.
    available() { return state === "closed" || (state === "open" && now() >= retryAt); },
    // Claims the right to call: always while closed; once (the half-open trial) when the backoff has passed.
    acquire() {
      if (state === "closed") return issue(false);
      if (state === "open" && now() >= retryAt) { move("half-open", reason); trial = issue(true); return trial; }
      return null;
    },
    success(token) {
      const kind = settle(token, "success");
      if (kind === "trial") { move("closed", null); backoff = options.baseBackoffMs; trial = null; consecutive = 0; calls = []; return true; }
      if (kind !== "current") return false;
      consecutive = 0;
      record(false);
      return true;
    },
    failure(token, why) {
      const kind = settle(token, "failure");
      if (kind === "trial") { backoff = Math.min(backoff * 2, options.maxBackoffMs); open(why); return true; }
      if (kind !== "current") return false;
      consecutive += 1;
      record(true);
      const failed = calls.filter((call) => call.failed).length;
      if (consecutive >= options.consecutiveFailures || (calls.length >= options.minCalls && failed / calls.length > options.failureRate)) open(why);
      return true;
    },
    // An attempt ended without a verdict on the provider (our own error): the trial's own token frees the trial for the
    // next caller; any other token is just spent.
    release(token) {
      if (settle(token, "release") !== "trial") return false;
      trial = null;
      move("open", reason);
      retryAt = now();
      return true;
    },
    snapshot() { return { state, since: new Date(since).toISOString(), reason: state === "closed" ? null : reason, generation }; },
  };
}

const keyOf = (model) => `${model.provider}/${model.id}`;
export const ELIGIBILITY_TTL_MS = 30_000;

function defaultEligibility(store, env) {
  // Loaded lazily: the clinical and Rx report readers pull in the eval and catalog modules.
  let loaded;
  const load = () => loaded ??= Promise.all([import("../eval/clinicalReport.js"), import("../rx/enablement.js"), import("../eval/specialistReport.js")])
    .then(([clinical, rx, specialist]) => ({
      clinical: clinical.createClinicalEligibility({ store }).isEligible,
      rx: rx.createRxEnablement({ store, env }).isEligible,
      specialist: specialist.createSpecialistGate({ store, env }).isEligible,
    }));
  return {
    clinical: async (model) => (await load()).clinical(model),
    rx: async (model) => (await load()).rx(model),
    specialist: async (model, agentId) => (await load()).specialist(agentId, model),
  };
}

export function createProviderPool({
  env = process.env, store = null, now = Date.now, diagnostics = () => {}, registry = agentRegistry, eligibility, alerts = null, clinicId = null,
  mode = embeddedMode(env), breaker: breakerOptions = {}, eligibilityTtlMs = ELIGIBILITY_TTL_MS,
  // #186 OBS-01: the operational metrics recorder (lib/metrics.js); null records nothing.
  metrics = null, clock = () => performance.now(),
} = {}) {
  const models = Object.freeze(configuredModels(env).map((model) => Object.freeze({ ...model })));
  const providers = [...new Set(models.map((m) => m.provider))];
  const breakers = new Map(providers.map((provider) => [provider, createBreaker({ now, ...breakerOptions })]));
  const checks = eligibility ?? defaultEligibility(store, env);
  const cache = new Map(); // `${suite}:${provider/id}` -> { at, eligible }
  const warned = new Set();
  let down = false;
  let failovers = 0;

  // A specialist's evidence is per agent (#163): the check and its cache key name the agent.
  async function eligible(suite, model, agentId) {
    const key = suite === "specialist" ? `${suite}:${agentId}:${keyOf(model)}` : `${suite}:${keyOf(model)}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < eligibilityTtlMs) return hit.eligible;
    let result = false;
    try { result = (await checks[suite]?.(model, agentId)) === true; }
    catch { diagnostics(`agent providers: eligibility check failed (suite=${suite} provider=${model.provider})`); }
    cache.set(key, { at: now(), eligible: result });
    return result;
  }

  // The agent's evaluated models, in configured order, before health is considered. reason: why the list is empty.
  async function evaluated(agentId) {
    const { evalSuite } = registry.get(agentId);
    // #214 N3: nothing configured. Production never falls back to the runtime's default model (no eligibility).
    if (!models.length) return { list: [], reason: "no_model" };
    if (evalSuite === "none") return { list: models.slice(0, 1), reason: null };
    const list = [];
    for (const [index, model] of models.entries()) {
      if (await eligible(evalSuite, model, agentId)) { list.push(model); continue; }
      if (index === 0 && mode === "development" && evalSuite !== "specialist") {
        if (!warned.has(`${agentId}:${keyOf(model)}`)) {
          warned.add(`${agentId}:${keyOf(model)}`);
          diagnostics(`agent providers: development mode is using an unevaluated first model (agent=${agentId} provider=${model.provider}); production needs a recorded ${evalSuite} report`);
        }
        list.push(model);
      }
    }
    return { list, reason: list.length ? null : "not_evaluated" };
  }

  async function candidates(agentId) {
    return (await evaluated(agentId)).list.filter((model) => breakers.get(model.provider).available());
  }

  function allDown(agentId, reason) {
    if (!down) {
      down = true;
      diagnostics(`agent providers: all providers down (agent=${agentId} reason=${reason})`);
      if (alerts) {
        let alert;
        // The outbox requires a clinic id; an unbound local clinic records "" (as for every other unbound row).
        try { alert = buildAlert("agent_providers_down", clinicId ?? "", { agent: agentId, reason }); } catch { alert = null; }
        if (alert) {
          Promise.resolve().then(() => alerts.emit(alert))
            .then((result) => { if (result?.outbox === "failed") throw new Error("outbox"); })
            .catch(() => diagnostics("agent providers: alert not recorded"));
        }
      }
    }
    return new ProviderUnavailableError(reason);
  }

  async function run(agentId, attempt, { deadline } = {}) {
    const { list, reason: empty } = await evaluated(agentId);
    if (!list.length) throw allDown(agentId, empty);
    let lastReason = "open_circuit";
    let index = 0;
    for (const [position, model] of list.entries()) {
      if (deadline !== undefined && deadline !== null && now() >= deadline) { lastReason = "budget"; break; }
      const breaker = breakers.get(model.provider);
      const token = breaker.acquire();
      if (!token) continue;
      // #186: the attempt may report the provider's usage on context.usage (lib/agents/failoverSession.js).
      const context = { index: index++, usage: null };
      const started = clock();
      const observe = (outcome) => {
        try { metrics?.observeProviderAttempt({ agent: agentId, provider: model.provider, outcome, durationMs: clock() - started, usage: context.usage }); }
        catch { /* metrics never change a model request */ }
      };
      try {
        const result = await attempt(model, context);
        observe("success");
        // #231: a stale completion (admitted before the circuit last changed) is the caller's result but no evidence:
        // it neither closes the circuit nor ends an all-down episode (HA-09: one alert per episode).
        if (breaker.success(token)) down = false;
        return result;
      } catch (error) {
        const reason = error instanceof ProviderAttemptError ? error.reason : null;
        observe(reason ?? "error");
        if (!reason) { breaker.release(token); throw error; }
        if (!FAILOVER.has(reason)) { breaker.success(token); throw error; } // the provider answered: healthy, and not failed over
        breaker.failure(token, reason);
        lastReason = reason;
        if (error.final) throw error;
        const next = list.slice(position + 1).find((m) => breakers.get(m.provider).available());
        if (next) {
          failovers += 1;
          diagnostics(`agent provider failover: agent=${agentId} provider=${model.provider} toProvider=${next.provider} reason=${reason}`);
        }
      }
    }
    throw allDown(agentId, lastReason);
  }

  async function status() {
    const { list } = await evaluated("clinic");
    const evaluatedProviders = new Set(list.map((m) => m.provider));
    const entries = providers.map((provider) => {
      const snapshot = breakers.get(provider).snapshot();
      return { provider, state: snapshot.state, since: snapshot.since, reason: snapshot.reason ?? (evaluatedProviders.has(provider) ? null : "not_evaluated") };
    });
    return { providers: entries, available: (await candidates("clinic")).length > 0, failovers };
  }

  // Forget cached eligibility (after recording a report in-process, and in tests).
  function refresh() { cache.clear(); }

  // Development with no configured model keeps pi's own default model and credentials (before #214); said once.
  function warnDefaultModel() {
    if (warned.has("*default")) return;
    warned.add("*default");
    diagnostics("agent providers: no model is configured, so development mode uses the runtime's default model without evaluation; production refuses to serve");
  }

  return Object.freeze({ models, mode, candidates, run, status, refresh, warnDefaultModel });
}
