import path from "node:path";
import { fileURLToPath } from "node:url";
import { readAgentInstructions } from "./agents/registry.js";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createApprovalGate } from "./approvalGate.js";
import { createSessionTools, sessionToolNames } from "./tools.js";
import { createStore } from "./store.js";
import { createRosterSlot } from "./rosterStore.js";
import { createVeterinarianRoster } from "./veterinarians.js";
import { createDurableState } from "./durableState.js";
import { configuredAuthority } from "./storage/select.js";
import { createClinicIdentity } from "./clinicIdentity.js";
import { agentExecutor, createWorkflowAudit } from "./workflowAudit.js";
import { logError } from "./log.js";
import { currentDrugCatalog } from "./rx/drugCatalog.js";
import { createLazyCatalog } from "./rx/lazyCatalog.js";
import { createRxEnablement } from "./rx/enablement.js";
import { createRxAgent, rxAgentEnabled } from "./rxAgent.js";
import { configuredModel, pinConfiguredModel } from "./agentModel.js";
import { agentSettingsManager } from "./agentSettings.js";
import { autonomousAgentsEnabled, createAgentJobs } from "./agents/jobs.js";
import { agentKillSwitch } from "./agents/switches.js";
import { runSpecialistModel } from "./agents/specialistSession.js";
import { intSetting } from "./envConfig.js";
import { createProviderPool } from "./agents/providerPool.js";
import { metrics as processMetrics } from "./metrics.js";
import { installFailover } from "./agents/failoverSession.js";
import { createClinicalEligibility } from "./eval/clinicalReport.js";
import { createAlertSink } from "./archive/alerts.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const AGENT_DIR = path.join(ROOT, "agent-home");
const MEMORY_DIR = process.env.VET_DATA_DIR ? path.resolve(process.env.VET_DATA_DIR) : path.join(AGENT_DIR, "memory");
if (process.env.VET_CLINIC_ID && process.env.VET_DATA_DIR && !path.isAbsolute(process.env.VET_DATA_DIR)) {
  throw new Error("VET_DATA_DIR must be an absolute path when VET_CLINIC_ID is configured");
}

// #138: the process roster. It reads the legacy file until server.js start() switches it to the database roster
// (lib/rosterStore.js), so this store, the approval gate and the HTTP routes always read the same roster.
export const veterinarians = createRosterSlot(createVeterinarianRoster());

export const store = createStore({
  patientsPath: path.join(MEMORY_DIR, "patients.json"),
  visitsPath: path.join(MEMORY_DIR, "visits.json"),
  authority: configuredAuthority(),
  veterinarians,
});

// #17: agent-session operations are executed by one stable system principal; the staff/integration
// initiator and the reviewing staff member are recorded separately on every event.
const clinicId = createClinicIdentity(process.env).clinicId;
export const executor = agentExecutor(clinicId);
export const workflow = createWorkflowAudit({ dataStore: store, executor, diagnostics: logError });

// #139: pending approvals are durable in the clinic authority (survive restarts, shared by replicas).
export const durableState = createDurableState({ authority: store.authority });

export const approvalGate = createApprovalGate({
  store,
  state: durableState,
  executor,
  workflow,
  timeoutMs: intSetting(process.env, "APPROVAL_TIMEOUT_MS"),
});

// Multi-agent: the prescription recommendation agent, consulted by the deterministic Ask Rx route (lib/rxAgent.js).
// Its FDA catalog is loaded lazily so a server that never consults it pays nothing; #138: always the active version.
export const rxCatalog = createLazyCatalog(currentDrugCatalog);
// Construct on deployment opt-in; every actual consultation additionally checks the clinic gate.
export const rxEnabled = rxAgentEnabled(process.env);
export const rxEnablement = createRxEnablement({ store, env: process.env });
// #214 HA-10 (K1, K2): which configured model serves each agent request; only evaluated models serve (see the module).
export const providerPool = createProviderPool({
  env: process.env, store, clinicId, diagnostics: logError, alerts: createAlertSink({ authority: store.authority }),
  eligibility: { clinical: createClinicalEligibility({ store }).isEligible, rx: rxEnablement.isEligible },
  metrics: processMetrics, // #186 OBS-01: provider attempts by agent
});
const builtRxAgent = rxEnabled ? createRxAgent({ store, workflow, catalog: rxCatalog, executor, clinicId, diagnostics: logError, pool: providerPool }) : null;
export const rxAgent = builtRxAgent ? { consult: async (request) => {
  if (!(await rxEnablement.status()).enabled) return { ok: false, code: "disabled", message: "Prescription recommendations are switched off" };
  return builtRxAgent.consult(request);
} } : null;

// MA-15: event-triggered, draft-only agents. Deployment switch here; each agent is also off per clinic until an admin
// turns it on (MA-16). A pinned model is required: unattended work must never fall back to a machine's stored login.
// #58 MA-16: the agents kill switch (VET_AGENTS_KILL_SWITCH=true) wins over both: no runner, no worker, no model call.
export const agentJobs = autonomousAgentsEnabled(process.env) && !agentKillSwitch(process.env) ? (() => {
  if (!configuredModel(process.env)) throw new Error("VET_AUTONOMOUS_AGENTS=true requires VET_AGENT_PROVIDER and VET_AGENT_MODEL (or VET_AGENT_MODELS)");
  const runModel = (job) => runSpecialistModel(job, { pool: providerPool });
  return createAgentJobs({ store, state: durableState, approvals: approvalGate, workflow, roster: veterinarians, clinicId, runModel, providerPool, diagnostics: logError });
})() : null;

let modelRuntimePromise;
function getModelRuntime() {
  if (!modelRuntimePromise) modelRuntimePromise = ModelRuntime.create();
  return modelRuntimePromise;
}

// Sessions have no filesystem/shell access at all — brain.md's data-model text
// is inlined into the system prompt so the agent doesn't need a `read` tool to
// find it, and every read/write goes through the typed tools in lib/tools.js.
// The clinical instructions are EXACTLY these two trusted files. pi's own context discovery is disabled
// (noContextFiles): it would otherwise read AGENTS.md/CLAUDE.md from every ancestor directory of agent-home,
// including the repository's developer instructions, into the clinical agent's prompt.
export async function trustedInstructions() {
  return readAgentInstructions("clinic");
}

// One reviewed settings snapshot per process, shared by the loader and every session (F1: never Pi's locking file storage).
let settingsManager;
const getSettingsManager = () => (settingsManager ??= agentSettingsManager(AGENT_DIR));

async function buildResourceLoader() {
  const instructions = await trustedInstructions();
  const loader = new DefaultResourceLoader({
    cwd: AGENT_DIR,
    agentDir: AGENT_DIR,
    settingsManager: getSettingsManager(),
    noContextFiles: true,
    agentsFilesOverride: () => ({ agentsFiles: instructions }),
    // Fail closed: no skill pi would otherwise discover (a file added under agent-home later) reaches a session. The agent
    // has no email or web tool; owner messages are sent only by code through the delivery outbox (lib/deliveryOutbox.js).
    skillsOverride: () => ({ skills: [], diagnostics: [] }),
  });
  await loader.reload();
  return loader;
}

let resourceLoaderPromise;
function getResourceLoader() {
  if (!resourceLoaderPromise) resourceLoaderPromise = buildResourceLoader();
  return resourceLoaderPromise;
}

const sessions = new Map(); // `${context}:${sessionId}` -> { session, lastUsed, runRef }
export const IDLE_TTL_MS = 60 * 60 * 1000;

// context ("chat" | "intake") picks the tool set; sessions are keyed per context so they never mix.
// run is the trusted server run for the current turn (lib/workflowAudit.js startRun); the session's
// tools trace every call against it. A session is reused across turns, so the run is updated per call.
export async function getOrCreateSession(sessionId, context = "chat", actor, run = null) {
  const key = `${context}:${sessionId}`;
  const existing = sessions.get(key);
  if (existing) {
    existing.lastUsed = Date.now();
    existing.runRef.current = run;
    return existing.session;
  }

  const runRef = { current: run };
  const [modelRuntime, resourceLoader] = await Promise.all([getModelRuntime(), getResourceLoader()]);
  const customTools = createSessionTools({
    store, approvals: approvalGate, workflow, sessionId, context, actor, currentRun: () => runRef.current,
  });

  const { session } = await createAgentSession({
    cwd: AGENT_DIR,
    agentDir: AGENT_DIR,
    settingsManager: getSettingsManager(),
    modelRuntime,
    resourceLoader,
    sessionManager: SessionManager.inMemory(AGENT_DIR),
    tools: sessionToolNames(context),
    customTools,
  });
  await pinConfiguredModel(session);
  installFailover(session, { pool: providerPool, agentId: "clinic" }); // chat and intake are both the clinic agent

  const raced = sessions.get(key);
  if (raced) {
    session.dispose();
    raced.runRef.current = run;
    return raced.session;
  }
  sessions.set(key, { session, lastUsed: Date.now(), runRef });
  return session;
}

// Disposal cancels the session's pending proposals (durably), so nothing can apply after it is gone.
export function disposeSession(sessionId) {
  for (const context of ["chat", "intake"]) {
    const key = `${context}:${sessionId}`;
    sessions.get(key)?.session.dispose();
    sessions.delete(key);
  }
  return approvalGate.cancelSession(sessionId, { reason: "session_closed" }).catch(() => 0);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of sessions) {
    if (now - entry.lastUsed > IDLE_TTL_MS) {
      entry.session.dispose();
      sessions.delete(id);
      // MA-30: only this context's proposals. The other context (or another replica) may still be in use.
      const [source, sessionId] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
      approvalGate.cancelSession(sessionId, { reason: "session_closed", source }).catch(() => {});
    }
  }
}, 10 * 60 * 1000).unref();
