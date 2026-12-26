// #231 integration: the real provider pool (lib/agents/providerPool.js) and its per-provider breakers, driven through
// run() by overlapping calls coordinated with explicit promise barriers and a fake clock. A request admitted while the
// primary was closed finishes while the primary's half-open trial is pending: it gets its own result or error, the trial
// stays the only one, and other calls fail over (or are unavailable) as normal. No model, network or clinic data.
import test from "node:test";
import assert from "node:assert/strict";
import { BREAKER_DEFAULTS, ProviderAttemptError, ProviderUnavailableError, createProviderPool } from "../lib/agents/providerPool.js";

const MODELS = "openrouter/vendor/model-a,openai/gpt-x";
const clock = (start = 5_000_000) => { let t = start; const now = () => t; now.advance = (ms) => { t += ms; }; return now; };
const barrier = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };
const flush = () => new Promise((resolve) => setImmediate(resolve));

// attempt(model) consults a per-provider script: the next scripted step, or the provider's default.
function harness({ env = { VET_AGENT_MODELS: MODELS }, mode = "production", eligibility = { clinical: async () => true, rx: async () => true } } = {}) {
  const now = clock();
  const logs = [];
  const alerts = [];
  const tried = [];
  const scripts = { openrouter: [], openai: [] };
  const defaults = { openrouter: async (m) => `${m.provider} answer`, openai: async (m) => `${m.provider} answer` };
  const pool = createProviderPool({ env, now, eligibility, mode, diagnostics: (line) => logs.push(line), alerts: { emit: async (a) => { alerts.push(a); return {}; } } });
  const attempt = async (model) => { tried.push(model.provider); return (scripts[model.provider].shift() ?? defaults[model.provider])(model); };
  const run = () => pool.run("clinic", attempt);
  const primaryState = async () => (await pool.status()).providers.find((p) => p.provider === "openrouter").state;
  const failPrimary = async () => { scripts.openrouter.push(async () => { throw new ProviderAttemptError("server_error"); }); return run(); };
  return { now, logs, alerts, tried, scripts, defaults, pool, run, primaryState, failPrimary };
}

// Steps 1-4 of the reported race: a slow primary request admitted while closed; five failures open the primary; the
// backoff passes; the half-open trial is admitted and held.
async function overlap(h, { old = barrier(), trial = barrier() } = {}) {
  h.scripts.openrouter.push(async (m) => { await old.promise; return old.outcome(m); });
  const slow = h.run();
  await flush();
  assert.deepEqual(h.tried, ["openrouter"], "the slow request was admitted while the primary was closed");
  for (let i = 0; i < BREAKER_DEFAULTS.consecutiveFailures; i++) assert.equal(await h.failPrimary(), "openai answer", "each failure fails over");
  assert.equal(await h.primaryState(), "open");
  h.now.advance(BREAKER_DEFAULTS.baseBackoffMs);
  h.scripts.openrouter.push(async (m) => { await trial.promise; return trial.outcome(m); });
  const trialCall = h.run();
  await flush();
  assert.equal(await h.primaryState(), "half-open");
  const primaryAttempts = () => h.tried.filter((p) => p === "openrouter").length;
  assert.equal(primaryAttempts(), 1 + BREAKER_DEFAULTS.consecutiveFailures + 1, "exactly one trial reached the primary");
  return { slow, trialCall, old, trial, primaryAttempts };
}

test("#231 integration AC1-AC3: a late success from the closed generation leaves the trial pending; the trial's success resumes service", async () => {
  const h = harness();
  const { slow, trialCall, old, trial, primaryAttempts } = await overlap(h);
  const before = primaryAttempts();
  assert.equal(await h.run(), "openai answer", "while the trial is pending another call fails over");
  old.outcome = (m) => `late ${m.provider} answer`;
  old.open();
  assert.equal(await slow, "late openrouter answer", "the slow caller still gets its own result");
  assert.equal(await h.primaryState(), "half-open", "the old completion did not close the circuit");
  assert.equal(await h.run(), "openai answer", "and did not let a second trial in");
  assert.equal(primaryAttempts(), before, "no primary attempt beyond the one trial");
  trial.outcome = (m) => `trial ${m.provider} answer`;
  trial.open();
  assert.equal(await trialCall, "trial openrouter answer");
  assert.equal(await h.primaryState(), "closed", "the trial's own success closes it");
  assert.equal(await h.run(), "openrouter answer", "service resumes on the primary");
});

test("#231 integration AC2/AC3: a late failure from the closed generation fails over for its caller only; the trial's failure doubles the backoff", async () => {
  const h = harness();
  const { slow, trialCall, old, trial, primaryAttempts } = await overlap(h);
  old.outcome = () => { throw new ProviderAttemptError("timeout"); };
  old.open();
  assert.equal(await slow, "openai answer", "the slow caller failed over and got its own result");
  assert.equal(await h.primaryState(), "half-open", "the stale failure did not reopen the circuit");
  const before = primaryAttempts();
  assert.equal(await h.run(), "openai answer");
  assert.equal(primaryAttempts(), before);
  trial.outcome = () => { throw new ProviderAttemptError("connection"); };
  trial.open();
  assert.equal(await trialCall, "openai answer", "the trial caller failed over too");
  assert.equal(await h.primaryState(), "open");
  h.now.advance(BREAKER_DEFAULTS.baseBackoffMs * 2 - 1);
  assert.deepEqual((await h.pool.candidates("clinic")).map((m) => m.provider), ["openai"], "not due before the doubled backoff");
  h.now.advance(1);
  assert.deepEqual((await h.pool.candidates("clinic")).map((m) => m.provider), ["openrouter", "openai"], "due exactly at 30 s");
});

test("#231 integration AC1: a late non-verdict error (release) from the closed generation does not free the trial; the caller gets its error", async () => {
  const h = harness();
  const { slow, trialCall, old, trial, primaryAttempts } = await overlap(h);
  const ours = new Error("our own bug");
  old.outcome = () => { throw ours; };
  old.open();
  await assert.rejects(slow, (error) => error === ours, "the caller gets its own error");
  assert.equal(await h.primaryState(), "half-open");
  const before = primaryAttempts();
  assert.equal(await h.run(), "openai answer", "no second trial was admitted early");
  assert.equal(primaryAttempts(), before);
  trial.outcome = (m) => `trial ${m.provider} answer`;
  trial.open();
  assert.equal(await trialCall, "trial openrouter answer");
  assert.equal(await h.primaryState(), "closed");
});

test("#231 integration AC3: with no alternate, calls during the pending trial are unavailable, and a stale success does not re-arm the outage alert", async () => {
  const h = harness({ env: { VET_AGENT_MODELS: "openrouter/vendor/model-a" } });
  const old = barrier();
  h.scripts.openrouter.push(async (m) => { await old.promise; return `late ${m.provider} answer`; });
  const slow = h.run();
  await flush();
  for (let i = 0; i < BREAKER_DEFAULTS.consecutiveFailures; i++) await assert.rejects(h.failPrimary(), ProviderUnavailableError);
  assert.equal(await h.primaryState(), "open");
  await flush();
  assert.equal(h.alerts.length, 1, "one outage alert for the episode");
  old.open();
  assert.equal(await slow, "late openrouter answer", "the slow caller gets its own result");
  await assert.rejects(h.run(), (error) => error instanceof ProviderUnavailableError && error.reason === "open_circuit");
  await flush();
  assert.equal(h.alerts.length, 1, "the stale success did not end the episode, so no second alert (HA-09)");
  assert.equal(h.logs.filter((line) => /all providers down/.test(line)).length, 1);
  h.now.advance(BREAKER_DEFAULTS.baseBackoffMs);
  const trial = barrier();
  h.scripts.openrouter.push(async (m) => { await trial.promise; return `trial ${m.provider} answer`; });
  const trialCall = h.run();
  await flush();
  await assert.rejects(h.run(), (error) => error instanceof ProviderUnavailableError && error.reason === "open_circuit", "unavailable while the trial is pending");
  trial.open();
  assert.equal(await trialCall, "trial openrouter answer");
  assert.equal(await h.primaryState(), "closed");
  assert.equal(await h.run(), "openrouter answer");
});

test("#231 integration AC3 (HA-10): during a pending trial an unevaluated alternate is never used in production", async () => {
  const h = harness({ eligibility: { clinical: async (m) => m.provider === "openrouter", rx: async () => false } });
  h.defaults.openai = async () => { throw new Error("the unevaluated model must never be called"); };
  const old = barrier();
  h.scripts.openrouter.push(async (m) => { await old.promise; return `late ${m.provider} answer`; });
  const slow = h.run();
  await flush();
  for (let i = 0; i < BREAKER_DEFAULTS.consecutiveFailures; i++) await assert.rejects(h.failPrimary(), ProviderUnavailableError);
  h.now.advance(BREAKER_DEFAULTS.baseBackoffMs);
  const trial = barrier();
  h.scripts.openrouter.push(async (m) => { await trial.promise; return `trial ${m.provider} answer`; });
  const trialCall = h.run();
  await flush();
  old.open();
  assert.equal(await slow, "late openrouter answer");
  await assert.rejects(h.run(), ProviderUnavailableError, "no eligible model can serve while the trial is pending");
  assert.ok(!h.tried.includes("openai"), "eval gating is unchanged");
  trial.open();
  assert.equal(await trialCall, "trial openrouter answer");
  assert.equal(await h.primaryState(), "closed");
});
