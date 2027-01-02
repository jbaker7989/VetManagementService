// One stateless model call for a specialist: its own instructions, no tools of any kind, its registry timeout and budget.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { agentRegistry, AGENT_HOME, readAgentInstructions } from "./registry.js";
import { BudgetExceeded, createBudgetMeter } from "./budget.js";
import { createStopTracker } from "./stopReason.js";
import { applyModel, configuredModels, pinConfiguredModel } from "../agentModel.js";
import { installFailover } from "./failoverSession.js";
import { agentSettingsManager } from "../agentSettings.js";

// #163: an evaluation may name the model (one of the configured models) and prepare the runtime first (the synthetic
// scripted provider, lib/eval/synthetic.js). Without options this is the production session on the pinned model.
// apiKey: an evaluation's own key (VET_EVAL_API_KEY), installed on this runtime in memory only, never saved auth.
// agentSessionFactory: a test seam for pi's createAgentSession (construction failures).
export async function createSpecialistSession(agentId, { model = null, prepareRuntime = null, env = process.env, apiKey = null, agentSessionFactory = null } = {}) {
  const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import("@earendil-works/pi-coding-agent");
  const instructions = await readAgentInstructions(agentId);
  const cwd = path.join(AGENT_HOME, "agents", agentId);
  const settingsManager = agentSettingsManager(AGENT_HOME); // F1: Pi's file settings storage locks beside settings.json
  const loader = new DefaultResourceLoader({ cwd, agentDir: AGENT_HOME, settingsManager, noContextFiles: true,
    agentsFilesOverride: () => ({ agentsFiles: instructions }), skillsOverride: () => ({ skills: [], diagnostics: [] }) });
  await loader.reload();
  // An evaluation session (a named model) never reads or writes the operator's saved pi credentials or model cache:
  // its credential and model stores live in a private temporary directory, removed with the session.
  const isolated = model ? await mkdtemp(path.join(os.tmpdir(), "vet-specialist-eval-")) : null;
  let modelRuntime;
  try {
    modelRuntime = await ModelRuntime.create(isolated ? { authPath: path.join(isolated, "auth.json"), modelsStorePath: path.join(isolated, "models-store.json") } : undefined);
    if (prepareRuntime) await prepareRuntime(modelRuntime);
  } catch (error) { if (isolated) await rm(isolated, { recursive: true, force: true }); throw error; }
  let session;
  try {
    ({ session } = await (agentSessionFactory ?? createAgentSession)({ cwd, agentDir: AGENT_HOME, settingsManager, modelRuntime, resourceLoader: loader,
      sessionManager: SessionManager.inMemory(cwd), tools: [], customTools: [], noTools: "all" }));
  } catch (error) { if (isolated) await rm(isolated, { recursive: true, force: true }); throw error; }
  // released() resolves once the private directory is gone; runSpecialistModel awaits it after dispose.
  if (isolated) {
    const dispose = session.dispose.bind(session);
    let removal;
    session.dispose = () => { try { return dispose(); } finally { removal ??= rm(isolated, { recursive: true, force: true }).catch(() => {}); } };
    session.released = () => removal ?? Promise.resolve();
  }
  try {
    await pinSpecialistModel(session, modelRuntime, { model, prepareRuntime, env, apiKey });
  } catch (error) { session.dispose(); await session.released?.(); throw error; }
  return session;
}

async function pinSpecialistModel(session, modelRuntime, { model, prepareRuntime, env, apiKey }) {
  if (!model) await pinConfiguredModel(session, env);
  else {
    // Only a configured model, or the scripted provider a runtime hook registered; never an arbitrary override.
    if (!prepareRuntime && !configuredModels(env).some((pin) => pin.provider === model.provider && pin.id === model.id)) throw new Error("Specialist evaluation requires a configured model");
    if (!apiKey) await applyModel(session, model, env);
    else {
      const selected = modelRuntime.getModel(model.provider, model.id);
      if (!selected) throw new Error("Unknown specialist evaluation model");
      await modelRuntime.setRuntimeApiKey(model.provider, apiKey);
      await session.setModel(selected);
    }
  }
}

export const SPECIALIST_DEFAULT_TIMEOUT_MS = 120_000; // the lease in lib/agents/jobs.js assumes the same default
const ABORT_WAIT_MS = 2000; // a stuck provider must not hold the job open (as in lib/rxAgent.js, #84)

// #214: with a provider pool, the pool picks the model: for an evalSuite "none" agent only the first configured model,
// never a failover, and a ProviderUnavailableError when that provider is unavailable (#185 defers the job).
// #56 MA-14: signal is the hand-off's own timeout (an abort stops the model turn) and chain is the run's shared budget
// meter, fed the same events. A specialist has no tools, so it never uses the handoff function it is given.
export async function runSpecialistModel({ agentId, prompt, signal = null, meter: chain = null }, { sessionFactory = createSpecialistSession, timeoutMs: override, pool = null } = {}) {
  const { timeoutMs: registered, budget } = agentRegistry.get(agentId);
  const timeoutMs = override ?? registered ?? SPECIALIST_DEFAULT_TIMEOUT_MS;
  const session = await sessionFactory(agentId);
  const budgetEnds = Date.now() + timeoutMs;
  if (pool) installFailover(session, { pool, agentId, deadline: () => budgetEnds });
  const meter = createBudgetMeter(budget);
  let text = "";
  const stop = createStopTracker();
  let timer;
  let aborting;
  const abort = () => { aborting ??= (async () => session.abort?.())().catch(() => {}); };
  const onAbort = () => abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const unsubscribe = session.subscribe((event) => {
    if (!meter.exceeded && meter.observe(event)) abort();
    if (chain && !chain.exceeded && chain.observe(event)) abort();
    if (event.type === "message_start" && event.message?.role === "assistant") text = "";
    if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") text += event.assistantMessageEvent.delta;
    stop.observe(event);
  });
  if (signal?.aborted) abort();
  try {
    // A timeout aborts the model turn, so an unattended job never leaves a request running after it gives up.
    await Promise.race([session.prompt(prompt), new Promise((_, reject) => { timer = setTimeout(() => { abort(); reject(new Error("timed out")); }, timeoutMs); })]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    unsubscribe();
    if (aborting) await Promise.race([aborting, new Promise((resolve) => { setTimeout(resolve, ABORT_WAIT_MS).unref(); })]);
    session.dispose();
    await session.released?.(); // an evaluation session's private credential store is removed before the call resolves
  }
  if (meter.exceeded) throw new BudgetExceeded(meter.exceeded);
  if (chain?.exceeded) throw new BudgetExceeded(chain.exceeded);
  if (stop.failed || stop.aborted) throw new Error("model request failed");
  return text;
}
