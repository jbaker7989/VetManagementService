// #214 HA-10 integration: real pi-coding-agent sessions from lib/agentSession.js against two stub provider servers on
// 127.0.0.1 (no network or paid model call), the real provider pool and the real clinical report store; and the real
// Rx agent, Rx enablement and store with scripted Rx model sessions. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startStubProvider, stubModelsJson } from "./helpers/stubProvider.js";
import { passingClinicalReport, passingRxReport } from "./helpers/clinicalReportFixture.js";

const SETTINGS = new URL("../agent-home/settings.json", import.meta.url);
const settingsBefore = await readFile(SETTINGS, "utf8");
const directory = await mkdtemp(path.join(os.tmpdir(), "vet-214-integration-"));
const memory = path.join(directory, "memory");
const piDir = path.join(directory, "pi");
await mkdir(memory);
await mkdir(piDir);
await writeFile(path.join(memory, "patients.json"), "[]");
await writeFile(path.join(memory, "visits.json"), "[]");
const primary = await startStubProvider({ name: "primary", mode: { type: "text", text: "Primary answer." } });
const failover = await startStubProvider({ name: "failover", mode: { type: "text", text: "Failover answer." } });
await writeFile(path.join(piDir, "models.json"), JSON.stringify(stubModelsJson({ primary, failover })));
const PRIMARY = { provider: "openrouter", id: "stub/primary" };
const OPENAI = { provider: "openai", id: "stub-failover" };
Object.assign(process.env, {
  VET_DATA_DIR: memory, VET_CLINIC_ID: "", PI_CODING_AGENT_DIR: piDir, VET_AGENT_MODELS: "openrouter/stub/primary,openai/stub-failover",
  VET_AGENT_PROVIDER: "", VET_AGENT_MODEL: "", VET_AGENT_STALL_TIMEOUT_MS: "3000", VET_AUTONOMOUS_AGENTS: "", VET_RX_AGENT_ENABLED: "",
});
const agentSession = await import("../lib/agentSession.js");
const { createProviderPool, ProviderUnavailableError } = await import("../lib/agents/providerPool.js");
const { installFailover } = await import("../lib/agents/failoverSession.js");
const { recordClinicalReport } = await import("../lib/eval/clinicalReport.js");
const ACTOR = { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" };
const SYSTEM = { type: "system", id: "clinical-eval", clinicId: null, role: null };

test.after(async () => {
  await primary.close();
  await failover.close();
  await agentSession.store.close?.();
  await rm(directory, { recursive: true, force: true });
});

const lastText = (session) => {
  const message = session.messages.filter((m) => m.role === "assistant").at(-1);
  return message?.content?.filter((c) => c.type === "text").map((c) => c.text).join("") ?? "";
};
const reset = () => { primary.requests = 0; failover.requests = 0; };

test("HA-10 integration: an unevaluated OpenAI model is never selected, even when the primary is down", async () => {
  reset();
  primary.set({ type: "status", status: 503 });
  failover.set({ type: "text", text: "must never be used" });
  const session = await agentSession.getOrCreateSession("it-unevaluated", "chat", ACTOR, null);
  await assert.rejects(session.prompt("Is anyone there?"), (error) => error instanceof ProviderUnavailableError && error.code === "PROVIDER_UNAVAILABLE");
  assert.equal(primary.requests, 1, "the development-mode primary was tried");
  assert.equal(failover.requests, 0, "no request reached the unevaluated failover model");
});

test("HA-10 integration: the primary times out and the turn completes on OpenAI (with its own clinical report)", async () => {
  await agentSession.store.checkReady?.();
  await recordClinicalReport({ store: agentSession.store, report: await passingClinicalReport(OPENAI), actor: SYSTEM });
  agentSession.providerPool.refresh();
  reset();
  primary.set({ type: "hang" });
  failover.set({ type: "text", text: "Failover answer." });
  const session = await agentSession.getOrCreateSession("it-timeout", "chat", ACTOR, null);
  const started = Date.now();
  await session.prompt("Hello");
  assert.ok(Date.now() - started < 10_000, "failed over within the stall budget, not a provider's own timeout");
  assert.equal(lastText(session), "Failover answer.");
  assert.deepEqual(session.servedModel, OPENAI, "the served model is known for the run's audit metadata");
  assert.equal(primary.requests, 1);
  assert.equal(failover.requests, 1);
  assert.equal(session.messages.filter((m) => m.role === "user").length, 1, "the turn was restarted, not continued: one user message");
  assert.equal(session.messages.filter((m) => m.role === "assistant").length, 1, "the half-finished attempt is not in the history");
});

test("HA-10 integration: after the primary recovers its breaker goes half-open, then closed", async () => {
  let t = 5_000_000;
  const now = () => t;
  const pool = createProviderPool({ env: process.env, now, mode: "production", eligibility: { clinical: async () => true, rx: async () => true }, alerts: { emit: async () => ({}) } });
  const session = await agentSession.getOrCreateSession("it-breaker", "chat", ACTOR, null);
  installFailover(session, { pool, agentId: "clinic" });
  reset();
  primary.set({ type: "status", status: 500 });
  failover.set({ type: "text", text: "Failover answer." });
  for (let i = 0; i < 5; i++) { await session.prompt(`turn ${i}`); assert.equal(lastText(session), "Failover answer."); }
  assert.equal(primary.requests, 5);
  assert.equal((await pool.status()).providers[0].state, "open");
  await session.prompt("while open");
  assert.equal(primary.requests, 5, "skipped while open");
  primary.set({ type: "text", text: "Primary is back." });
  t += 15_000;
  await session.prompt("after backoff");
  assert.equal(primary.requests, 6, "one half-open trial");
  assert.equal(lastText(session), "Primary is back.");
  assert.deepEqual(session.servedModel, PRIMARY);
  assert.equal((await pool.status()).providers[0].state, "closed");
  assert.equal(await readFile(SETTINGS, "utf8"), settingsBefore, "failover never writes pi's settings (agent-home/settings.json is part of the Rx behaviour digest)");
});

// --- Rx: a consultation fails over only to a model with its own passing Rx report ---------------------------------

const { createTempStore } = await import("./helpers/app.js");
const { createRxAgent } = await import("../lib/rxAgent.js");
const { createRxEnablement, recordRxReport } = await import("../lib/rx/enablement.js");
const { createDrugCatalog } = await import("../lib/rx/drugCatalog.js");
const { parseEcfrPart } = await import("../lib/rx/ecfrParser.js");

const ECFR = `<?xml version="1.0"?>
<DIV5 N="520" TYPE="PART"><HEAD>PART 520</HEAD>
<DIV8 N="520.304" TYPE="SECTION"><HEAD>&#xA7; 520.304 Carprofen.</HEAD>
<P>(c) <I>Conditions of use in dogs</I>&#x2014;(1) <I>Amount.</I> 2 mg per pound (/lb) of body weight once daily.</P>
<P>(2) <I>Indications for use.</I> For the relief of pain and inflammation associated with osteoarthritis.</P>
<P>(3) <I>Limitations.</I> Federal Law restricts this drug to use by or on the order of a licensed veterinarian.</P>
</DIV8></DIV5>`;
const RECOMMENDATION = JSON.stringify({
  catalogAsOf: "2026-12-17", species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
  options: [{ cfr: "21 CFR 520.304", name: "Carprofen", route: "oral", rxOnly: true, species: ["dog"],
    labelAmountQuote: "2 mg per pound (/lb) of body weight once daily.", indicationsQuote: "For the relief of pain and inflammation associated with osteoarthritis.", cautions: [] }],
  questions: [], rejectedCount: 0,
});

// A scripted pi-like session: the openrouter model returns a 503, every other model the recommendation.
function scriptedRxSessions() {
  const prompted = [];
  const factory = async () => {
    const listeners = new Set();
    const emit = (event) => { for (const fn of listeners) fn(event); };
    const session = {
      model: null, agent: { state: { messages: [] } },
      modelRuntime: { getModel: (provider, id) => ({ provider, id }), setRuntimeApiKey: async () => {} },
      async setModel(model) { session.model = model; },
      setAutoRetryEnabled() {},
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      async prompt() {
        prompted.push(`${session.model.provider}/${session.model.id}`);
        session.agent.state.messages.push({ role: "user" });
        emit({ type: "message_start", message: { role: "assistant" } });
        if (session.model.provider === "openrouter") {
          emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "503 Service Unavailable" } });
          return;
        }
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: RECOMMENDATION } });
        emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
      },
      async abort() {}, dispose() {},
    };
    return session;
  };
  return { factory, prompted };
}

test("HA-10 integration: an Rx consultation fails over only to a model with its own passing Rx report", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", weightKg: 20, owner: { name: "Sam Lee", phone: "555-0100" } }] });
  t.after(() => temp.close());
  const env = { VET_AGENT_MODELS: "openrouter/stub/primary,openai/gpt-no-report,openai/gpt-rx", VET_RX_AGENT_ENABLED: "true" };
  await recordRxReport({ store: temp.store, report: await passingRxReport({ provider: "openai", id: "gpt-rx" }), actor: SYSTEM });
  const enablement = createRxEnablement({ store: temp.store, env });
  const pool = createProviderPool({ env, mode: "production", eligibility: { clinical: async () => false, rx: enablement.isEligible }, alerts: { emit: async () => ({}) } });
  assert.deepEqual((await pool.candidates("rx-recommendation")).map((m) => m.id), ["gpt-rx"], "the primary and gpt-no-report have no Rx report");

  const catalog = createDrugCatalog({ catalog: { asOf: "2026-12-17", drugs: parseEcfrPart(ECFR) } });
  const { factory, prompted } = scriptedRxSessions();
  const agent = createRxAgent({ store: temp.store, catalog, executor: SYSTEM, sessionFactory: factory, pool, env,
    catalogManifest: { catalogVersion: catalog.catalogVersion, sources: { ecfr: { asOf: catalog.asOf } } }, now: () => Date.parse(catalog.asOf) });
  const outcome = await agent.consult({ patientId: "p-1", question: "Pain relief for arthritis?", initiator: ACTOR });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.deepEqual(prompted, ["openai/gpt-rx"], "only the evaluated model was ever prompted");

  // With a report for the primary as well, a primary outage fails over to gpt-rx, never to gpt-no-report.
  await recordRxReport({ store: temp.store, report: await passingRxReport({ provider: "openrouter", id: "stub/primary" }), actor: SYSTEM });
  pool.refresh();
  prompted.length = 0;
  const second = await agent.consult({ patientId: "p-1", question: "Pain relief for arthritis?", initiator: ACTOR });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.deepEqual(prompted, ["openrouter/stub/primary", "openai/gpt-rx"]);
});
