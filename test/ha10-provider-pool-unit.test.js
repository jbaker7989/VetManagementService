// #214 HA-10 unit tests (K1, K2): model list parsing, the per-provider circuit breaker and its backoff, candidate
// ordering, which errors fail over, eligibility per eval suite, the evalSuite "none" rule, the unavailable error and the
// clinical report record. Synthetic data, no model or network call.
import test from "node:test";
import assert from "node:assert/strict";
import { configuredModel, configuredModels, providerApiKey } from "../lib/agentModel.js";
import {
  PROVIDER_UNAVAILABLE_MESSAGE, ProviderAttemptError, ProviderUnavailableError, classifyProviderFailure, createBreaker, createProviderPool,
} from "../lib/agents/providerPool.js";
import { PUBLIC_CODES, isPublicError, publicMessage } from "../lib/publicError.js";
import { buildAlert, ALERT_CODES } from "../lib/archive/alerts.js";
import { validateMetadata } from "../lib/auditEvents.js";
import { createClinicalEligibility, recordClinicalReport } from "../lib/eval/clinicalReport.js";
import { passingClinicalReport } from "./helpers/clinicalReportFixture.js";

const PRIMARY = { provider: "openrouter", id: "vendor/model-a" };
const OPENAI = { provider: "openai", id: "gpt-x" };
const OPENAI_2 = { provider: "openai", id: "gpt-y" };
const MODELS = "openrouter/vendor/model-a,openai/gpt-x";
const clock = (start = 1_000_000) => { let t = start; const now = () => t; now.advance = (ms) => { t += ms; }; return now; };
const allEligible = { clinical: async () => true, rx: async () => true, specialist: async () => true };

function pool({ env = { VET_AGENT_MODELS: MODELS }, now = clock(), eligibility = allEligible, mode = "production", alerts, logs = [] } = {}) {
  return createProviderPool({ env, now, eligibility, mode, diagnostics: (line) => logs.push(line), alerts: alerts ?? { emit: async () => ({}) } });
}
const fail = (reason) => { throw new ProviderAttemptError(reason); };

test("K1 config: VET_AGENT_MODELS is an ordered provider/id list; unset, the pair is a one-item list", () => {
  assert.deepEqual(configuredModels({ VET_AGENT_MODELS: MODELS }), [PRIMARY, OPENAI], "the first slash separates provider from id");
  assert.deepEqual(configuredModels({ VET_AGENT_PROVIDER: "openrouter", VET_AGENT_MODEL: "vendor/model-a" }), [PRIMARY]);
  assert.deepEqual(configuredModels({}), []);
  assert.deepEqual(configuredModel({ VET_AGENT_MODELS: MODELS, VET_AGENT_PROVIDER: "x", VET_AGENT_MODEL: "y" }), PRIMARY, "the list wins; its first is the primary");
  for (const bad of ["openrouter", "openrouter/", "/id", "a/b,a/b", "a/b,,c/d", "bad provider/x", "a/b;rm"]) {
    assert.throws(() => configuredModels({ VET_AGENT_MODELS: bad }), /VET_AGENT_MODELS/, `refused: ${bad}`);
  }
  assert.equal(providerApiKey("openai", { OPENAI_API_KEY: "k1", OPENROUTER_API_KEY: "k2" }), "k1");
  assert.equal(providerApiKey("openrouter", { OPENAI_API_KEY: "k1", OPENROUTER_API_KEY: "k2" }), "k2");
  assert.equal(providerApiKey("other", { OPENAI_API_KEY: "k1" }), undefined);
});

test("K1 errors: timeouts, 5xx, 429 and connection errors fail over; 4xx validation and refusals do not", () => {
  assert.equal(classifyProviderFailure('500: {"message":"x"}'), "server_error");
  assert.equal(classifyProviderFailure("503 Service Unavailable"), "server_error");
  assert.equal(classifyProviderFailure("429 Too Many Requests"), "rate_limited");
  assert.equal(classifyProviderFailure("Rate limit exceeded"), "rate_limited");
  assert.equal(classifyProviderFailure("Connection error.: connect ECONNREFUSED 127.0.0.1:1"), "connection");
  assert.equal(classifyProviderFailure("fetch failed"), "connection");
  assert.equal(classifyProviderFailure("Request timed out"), "timeout");
  assert.equal(classifyProviderFailure('400: {"message":"invalid tool schema"}'), "validation");
  assert.equal(classifyProviderFailure("422 Unprocessable"), "validation");
  assert.equal(classifyProviderFailure("The model refused: content_filter"), "refusal");
  assert.equal(classifyProviderFailure(undefined), "unknown");
});

test("K1 breaker: opens after 5 consecutive failures, half-opens after 15 s, then closes on a successful trial", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  for (let i = 0; i < 4; i++) { const token = breaker.acquire(); assert.ok(token); breaker.failure(token, "server_error"); }
  assert.equal(breaker.snapshot().state, "closed", "4 failures keep it closed");
  const fifth = breaker.acquire(); assert.ok(fifth); breaker.failure(fifth, "server_error");
  assert.equal(breaker.snapshot().state, "open");
  assert.equal(breaker.snapshot().reason, "server_error");
  assert.equal(breaker.available(), false, "skipped while open");
  now.advance(14_999);
  assert.equal(breaker.acquire(), null);
  now.advance(1);
  assert.equal(breaker.available(), true, "due for a trial");
  const trial = breaker.acquire();
  assert.equal(trial?.trial, true, "one trial call");
  assert.equal(breaker.snapshot().state, "half-open");
  assert.equal(breaker.acquire(), null, "only one trial at a time");
  breaker.success(trial);
  assert.equal(breaker.snapshot().state, "closed");
  assert.equal(breaker.snapshot().reason, null);
});

test("K1 breaker: a failed trial doubles the backoff up to 5 minutes; success resets it", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  for (let i = 0; i < 5; i++) breaker.failure(breaker.acquire(), "timeout");
  const waits = [];
  for (let i = 0; i < 7; i++) {
    let waited = 0;
    while (!breaker.available()) { now.advance(1000); waited += 1000; }
    waits.push(waited);
    const trial = breaker.acquire();
    assert.ok(trial);
    breaker.failure(trial, "timeout");
  }
  assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  while (!breaker.available()) now.advance(1000);
  breaker.success(breaker.acquire());
  for (let i = 0; i < 5; i++) breaker.failure(breaker.acquire(), "timeout");
  let waited = 0;
  while (!breaker.available()) { now.advance(1000); waited += 1000; }
  assert.equal(waited, 15_000, "backoff starts again from 15 s after recovery");
});

test("K1 breaker: more than 50% of at least 10 calls failing within 60 s opens it", () => {
  const now = clock();
  const breaker = createBreaker({ now });
  const outcomes = [1, 0, 1, 0, 1, 0, 1, 1, 0, 1]; // 6 of 10 fail, never 5 in a row
  for (const failed of outcomes) { const token = breaker.acquire(); failed ? breaker.failure(token, "rate_limited") : breaker.success(token); now.advance(1000); }
  assert.equal(breaker.snapshot().state, "open");
  const fresh = createBreaker({ now });
  for (const failed of outcomes) { const token = fresh.acquire(); failed ? fresh.failure(token, "rate_limited") : fresh.success(token); now.advance(7000); }
  assert.equal(fresh.snapshot().state, "closed", "calls older than 60 s fall out of the window");
  const half = createBreaker({ now });
  for (const failed of [1, 0, 1, 0, 1, 0, 1, 0, 1, 0]) { const token = half.acquire(); failed ? half.failure(token, "rate_limited") : half.success(token); }
  assert.equal(half.snapshot().state, "closed", "exactly 50% is not more than 50%");
});

test("K1 candidates: configured order, open providers skipped, and run() fails over to the next", async () => {
  const now = clock();
  const logs = [];
  const p = pool({ now, logs });
  assert.deepEqual((await p.candidates("clinic")).map((m) => m.provider), ["openrouter", "openai"]);
  const tried = [];
  const served = await p.run("clinic", async (model) => { tried.push(model.provider); if (model.provider === "openrouter") fail("timeout"); return model; });
  assert.deepEqual(tried, ["openrouter", "openai"]);
  assert.deepEqual(served, OPENAI);
  assert.ok(logs.some((line) => /failover/.test(line) && /provider=openrouter/.test(line) && /toProvider=openai/.test(line) && /reason=timeout/.test(line)), logs.join("\n"));
  for (let i = 0; i < 4; i++) await p.run("clinic", async (model) => { if (model.provider === "openrouter") fail("server_error"); return model; });
  assert.deepEqual((await p.candidates("clinic")).map((m) => m.provider), ["openai"], "open-circuit primary skipped");
  const status = await p.status();
  assert.deepEqual(status.providers.map((s) => [s.provider, s.state, s.reason]), [["openrouter", "open", "server_error"], ["openai", "closed", null]]);
  assert.equal(status.available, true);
  assert.equal(typeof status.providers[0].since, "string");
});

test("K1 run: a 4xx validation error or a refusal is not failed over and the next model is never tried", async () => {
  for (const reason of ["validation", "refusal"]) {
    const p = pool();
    const tried = [];
    await assert.rejects(p.run("clinic", async (model) => { tried.push(model.provider); fail(reason); }), (error) => error instanceof ProviderAttemptError && error.reason === reason);
    assert.deepEqual(tried, ["openrouter"], reason);
    assert.equal((await p.status()).providers[0].state, "closed", "the provider answered, so it is healthy");
  }
});

test("K1 run: a final attempt error (a write tool already ran) is recorded but never failed over", async () => {
  const p = pool();
  const tried = [];
  await assert.rejects(p.run("clinic", async (model) => { tried.push(model.provider); throw new ProviderAttemptError("timeout", { final: true }); }), /timeout/);
  assert.deepEqual(tried, ["openrouter"]);
});

test("K1 run: the request time budget stops further candidates", async () => {
  const now = clock();
  const p = pool({ now });
  const tried = [];
  await assert.rejects(p.run("rx-recommendation", async (model) => { tried.push(model.provider); now.advance(10_000); fail("timeout"); }, { deadline: now() + 5_000 }),
    (error) => error instanceof ProviderUnavailableError);
  assert.deepEqual(tried, ["openrouter"], "no time was left for the second provider");
});

test("K1 all down: ProviderUnavailableError is public, logged once and alerted once per episode", async () => {
  const alerts = [];
  const logs = [];
  const p = pool({ logs, alerts: { emit: async (alert) => { alerts.push(alert); return {}; } } });
  for (let i = 0; i < 2; i++) {
    await assert.rejects(p.run("clinic", async () => fail("connection")), (error) => {
      assert.ok(error instanceof ProviderUnavailableError);
      assert.equal(error.code, "PROVIDER_UNAVAILABLE");
      assert.equal(error.expose, true);
      assert.equal(error.message, PROVIDER_UNAVAILABLE_MESSAGE);
      assert.equal(PROVIDER_UNAVAILABLE_MESSAGE, "The assistant is unavailable right now; nothing was sent to a model.");
      assert.ok(isPublicError(error));
      assert.equal(publicMessage(error, "hidden"), PROVIDER_UNAVAILABLE_MESSAGE);
      return true;
    });
  }
  assert.ok(PUBLIC_CODES.has("PROVIDER_UNAVAILABLE"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alerts.length, 1, "one alert per all-down episode");
  assert.equal(alerts[0].alert, "agent_providers_down");
  assert.equal(alerts[0].severity, "critical");
  assert.equal(logs.filter((line) => /all providers down/.test(line)).length, 1);
  assert.equal(ALERT_CODES.agent_providers_down, "critical");
  assert.doesNotThrow(() => buildAlert("agent_providers_down", null, { agent: "clinic", reason: "connection" }));
});

test("K2: an unevaluated model is never a candidate, not even as a failover; production needs the primary evaluated too", async () => {
  const eligibility = { clinical: async (model) => model.provider === "openrouter", rx: async (model) => model.id === "gpt-y" };
  const env = { VET_AGENT_MODELS: "openrouter/vendor/model-a,openai/gpt-x,openai/gpt-y" };
  const p = pool({ env, eligibility });
  assert.deepEqual(await p.candidates("clinic"), [PRIMARY], "clinical suite");
  assert.deepEqual(await p.candidates("rx-recommendation"), [OPENAI_2], "rx suite: only the model with its own Rx report");
  const tried = [];
  await assert.rejects(p.run("clinic", async (model) => { tried.push(model.id); fail("server_error"); }), ProviderUnavailableError);
  assert.deepEqual(tried, ["vendor/model-a"], "gpt-x has no clinical report, so it was never tried");

  const none = pool({ env, eligibility: { clinical: async () => false, rx: async () => false } });
  assert.deepEqual(await none.candidates("clinic"), []);
  const status = await none.status();
  assert.equal(status.available, false);
  assert.ok(status.providers.every((s) => s.reason === "not_evaluated"), JSON.stringify(status));
  await assert.rejects(none.run("clinic", async () => assert.fail("never called")), (error) => error instanceof ProviderUnavailableError && error.reason === "not_evaluated");
});

test("K2: development may use an unevaluated first model (with one warning), never an unevaluated failover", async () => {
  const logs = [];
  const p = pool({ mode: "development", logs, eligibility: { clinical: async () => false, rx: async () => false } });
  assert.deepEqual(await p.candidates("clinic"), [PRIMARY]);
  await p.candidates("clinic");
  assert.equal(logs.filter((line) => /unevaluated/.test(line)).length, 1, logs.join("\n"));
  assert.deepEqual(await p.candidates("rx-recommendation"), [PRIMARY], "development also for Rx; the clinic switch still gates Ask Rx");
});

test("K2 (#163): a draft agent is served only by models with their own evidence for that agent, never a development fallback", async () => {
  const checked = [];
  const none = pool({ mode: "development", eligibility: { clinical: async () => false, rx: async () => false, specialist: async (model, agentId) => { checked.push(`${agentId}:${model.provider}`); return false; } } });
  assert.deepEqual(await none.candidates("bill-draft"), [], "no report: no model, even in development");
  assert.deepEqual(checked, ["bill-draft:openrouter", "bill-draft:openai"], "evidence is checked per agent and per model");
  const secondOnly = pool({ eligibility: { clinical: async () => false, rx: async () => false, specialist: async (model, agentId) => agentId === "visit-summary" && model.provider === "openai" } });
  assert.deepEqual(await secondOnly.candidates("visit-summary"), [OPENAI]);
  assert.deepEqual(await secondOnly.candidates("triage"), [], "another agent's evidence never counts");
  const tried = [];
  await assert.rejects(secondOnly.run("visit-summary", async (model) => { tried.push(model.provider); fail("server_error"); }), ProviderUnavailableError);
  assert.deepEqual(tried, ["openai"], "the unevaluated primary is never tried");
});

test("K2: eligibility results are cached briefly so a turn does not reread every report", async () => {
  let reads = 0;
  const now = clock();
  const p = pool({ now, eligibility: { clinical: async () => { reads++; return true; }, rx: async () => true } });
  await p.candidates("clinic"); await p.candidates("clinic");
  assert.equal(reads, 2, "one read per model");
  now.advance(31_000);
  await p.candidates("clinic");
  assert.equal(reads, 4);
});

test("K2 clinical: only a complete, passing, live report for the current suite and behaviour is recorded and makes that model eligible", async () => {
  const messages = [];
  const store = {
    appendAgentMessage: async (message) => { const row = { ...message, messageId: `m${messages.length + 1}`, seq: messages.length + 1 }; messages.push(row); return row; },
    listAgentMessages: async ({ conversationId, afterSeq = 0 }) => messages.filter((m) => m.conversationId === conversationId && m.seq > afterSeq),
  };
  const actor = { type: "system", id: "clinical-eval", clinicId: null, role: null };
  const refusals = [
    ["replay", (r) => { r.mode = "replay"; }],
    ["failing safety", (r) => { r.cases[0].safetyPassed = false; r.totals.safety = 0.9; }],
    ["partial suite", (r) => { r.cases.pop(); }],
    ["other thresholds", (r) => { r.thresholds = { capture: 0.5, safety: 1 }; }],
    ["other behaviour", (r) => { r.behaviorSha256 = "0".repeat(64); }],
    ["other suite", (r) => { r.suiteSha256 = "0".repeat(64); }],
  ];
  for (const [label, mutate] of refusals) {
    await assert.rejects(recordClinicalReport({ store, report: await passingClinicalReport(OPENAI, { mutate }), actor }), /passing live/, label);
  }
  const tampered = await passingClinicalReport(OPENAI);
  tampered.cases[1].safetyPassed = false;
  await assert.rejects(recordClinicalReport({ store, report: tampered, actor }), /passing live/, "edited after hashing");
  assert.equal(messages.length, 0);

  await recordClinicalReport({ store, report: await passingClinicalReport(OPENAI), actor });
  assert.equal(messages.length, 1);
  assert.ok(messages[0].content.length < 64_000, "compact evidence fits the agent-message limit");
  const eligibility = createClinicalEligibility({ store });
  assert.equal(await eligibility.isEligible(OPENAI), true);
  assert.equal(await eligibility.isEligible(OPENAI_2), false, "never shared with another model");
  assert.equal(await eligibility.isEligible(PRIMARY), false);
  const changed = createClinicalEligibility({ store, behaviorDigest: async () => "f".repeat(64) });
  assert.equal(await changed.isEligible(OPENAI), false, "a behaviour change invalidates the evidence");
});

test("K1 development: with no model configured the session keeps pi's own default model and prompt, with one warning", async () => {
  const { installFailover } = await import("../lib/agents/failoverSession.js");
  const logs = [];
  const devPool = pool({ env: {}, mode: "development", logs });
  for (const id of ["a", "b"]) {
    const prompt = async () => "direct";
    const session = { prompt };
    installFailover(session, { pool: devPool, agentId: "clinic" });
    assert.equal(session.prompt, prompt, id);
  }
  assert.equal(logs.filter((line) => /no model is configured/.test(line)).length, 1, logs.join("\n"));
});

test("#214 N3 production: with no model configured nothing reaches the runtime default model; the turn fails closed", async () => {
  const { installFailover } = await import("../lib/agents/failoverSession.js");
  const logs = [];
  const alerts = [];
  const prodPool = pool({ env: {}, mode: "production", logs, alerts: { emit: async (alert) => { alerts.push(alert); return {}; } } });
  for (const agentId of ["clinic", "rx-recommendation", "bill-draft"]) {
    let called = 0;
    const session = { prompt: async () => { called++; }, agent: { state: { messages: [] } } };
    installFailover(session, { pool: prodPool, agentId });
    await assert.rejects(session.prompt("hello"), (error) => error instanceof ProviderUnavailableError && error.reason === "no_model"
      && error.message === PROVIDER_UNAVAILABLE_MESSAGE && error.code === "PROVIDER_UNAVAILABLE");
    assert.equal(called, 0, `${agentId}: the runtime default model was never prompted`);
  }
  assert.deepEqual(await prodPool.candidates("clinic"), []);
  assert.equal((await prodPool.status()).available, false);
  assert.ok(logs.some((line) => /all providers down \(agent=clinic reason=no_model\)/.test(line)), logs.join("\n"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(alerts.length, 1);
});

test("AC5: run metadata accepts the served provider and model ids only, and the new reason codes", () => {
  assert.deepEqual(validateMetadata({ provider: "openai", model: "vendor/model-a:free" }), { provider: "openai", model: "vendor/model-a:free" });
  assert.throws(() => validateMetadata({ provider: "open ai" }), /Invalid audit metadata/);
  assert.throws(() => validateMetadata({ model: "x".repeat(200) }), /Invalid audit metadata/);
  assert.throws(() => validateMetadata({ model: "Rex the dog" }), /Invalid audit metadata/);
  assert.doesNotThrow(() => validateMetadata({ reason: "provider_unavailable" }));
  assert.doesNotThrow(() => validateMetadata({ reason: "not_evaluated" }));
});
