import "dotenv/config";
// #190: refuses a missing, unknown or under-configured VET_MODE before anything else loads.
import "./lib/startupGuard.js";
import { redactModelText } from "./lib/modelPrivacy.js";
import { catalogFlagsConfig, matchingCatalogDiff, readCatalogFlagsDiff, readFlagsCatalog } from "./lib/catalogFlags.js";
import { catalogAge, catalogAgeConfig, readCatalogManifest, catalogResponse, catalogWarning, withCatalogWarning, CATALOG_EXPIRED } from "./lib/rx/catalogAge.js";
import { createRxEnablement } from "./lib/rx/enablement.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { approvalGate, getOrCreateSession, IDLE_TTL_MS, store, agentJobs as defaultAgentJobs, providerPool as defaultProviderPool, rxAgent as defaultRxAgent, workflow as agentWorkflow, veterinarians as processRoster } from "./lib/agentSession.js";
import { canConsultRx, INVALID_SPECIES, LOG_UNAVAILABLE, NOT_A_VETERINARIAN, RX_FAILED, RX_PATIENT_NOT_FOUND, RX_UNVERIFIABLE, SPECIES_MISSING } from "./lib/rxAgent.js";
import { deceasedBody, isDeceased } from "./lib/patientStatus.js";
import { auditTrackerSettings, createAudit } from "./lib/audit.js";
import { AUDIT_UNAVAILABLE, MAX_SCOPE_IDS, createHttpAudit, pageOf } from "./lib/httpAudit.js";
import { assignVeterinarian } from "./lib/assignment.js";
import { findInstructionLike } from "./lib/injectionDetector.js";
import { buildTextIntakePrompt, commitIntake, matchedPatientIds, MAX_UPLOAD_BYTES, parseUpload, planIntake, previewIntake, sanitizeFilename } from "./lib/intake.js";
import { summarizePatient } from "./lib/modelViews.js";
import { agentRegistry } from "./lib/agents/registry.js";
import { BudgetExceeded, createBudgetMeter } from "./lib/agents/budget.js";
import { readFeeSchedule } from "./lib/agents/feeSchedule.js";
import { isAgentSession } from "./lib/agents/jobRecords.js";
import { startAgentWorker } from "./lib/agents/jobs.js";
import { AGENT_DISABLED, agentKillSwitch, effectiveAgentState, validateSwitchChange } from "./lib/agents/switches.js";
import { createStopTracker } from "./lib/agents/stopReason.js";
import { createSpecialistGate } from "./lib/eval/specialistReport.js";
import { bindTurnFence, createMemoryTurnLeases, createTurnLeases, isTurnFenced } from "./lib/turnLeases.js";
import { RECOVERY_NOTICE, SESSION_RECOVERED, createTranscripts, recoveryContext, retentionMsFrom } from "./lib/chatTranscripts.js";
import { DEFAULT_TURN_LEASE_MS, leaseMsFrom } from "./lib/leases.js";
import { createStreamScrubber } from "./lib/outputFilter.js";
import { createPendingStore } from "./lib/pendingStore.js";
import { createDurableState, createMemoryState } from "./lib/durableState.js";
import { createClockMonitor } from "./lib/clockSkew.js";
import { resolveTrustProxy } from "./lib/trustProxy.js";
import { securityHeadersMiddleware } from "./lib/securityHeaders.js";
import { createRateLimiter } from "./lib/rateLimiter.js";
import { createRequestGuard } from "./lib/requestGuard.js";
import { collectCredentialExpiry } from "./lib/credentialExpiry.js";
import { log, logError } from "./lib/log.js";
import { logHiddenError, publicMessage } from "./lib/publicError.js";
import { isProviderUnavailable, PROVIDER_UNAVAILABLE, PROVIDER_UNAVAILABLE_MESSAGE } from "./lib/agents/providerOutage.js";
import { createSessionRegistry } from "./lib/sessionRegistry.js";
import { createRequestDrain, installShutdown } from "./lib/shutdown.js";
import { catalogRefreshJob, createScheduler, isFenced } from "./lib/scheduledWork.js";
import { intSetting, InvalidIntegerSetting } from "./lib/envConfig.js";
import { configuredAuthority, databaseReadiness } from "./lib/storage/select.js";
import { DEVELOPMENT_WARNING, assertOperatingMode, assertPrescriberLinks, assertSafeAgentSettings, embeddedMode, resolveListenHost, resolveListenPort } from "./lib/startupChecks.js";
import { ROSTER_ADMIN_ACTION, createDatabaseRoster } from "./lib/rosterStore.js";
import { prepareReferenceData, refreshActiveCatalog } from "./lib/referenceData.js";
import { activeCatalog, isDatabaseCatalogRequired, requireDatabaseCatalog } from "./lib/rx/activeCatalog.js";
import { createClinicIdentity } from "./lib/clinicIdentity.js";
import { assertClinicConfiguration } from "./lib/clinicBindingGuard.js";
import { createStaffOidc } from "./lib/staffOidc.js";
import { agentExecutor, createWorkflowAudit, reasonFor, recoverExpiredRuns, recoverInterruptedWorkflows } from "./lib/workflowAudit.js";
import { createDeliveryOutbox } from "./lib/deliveryOutbox.js";
import { auditPermission, registerAuditHistoryRoutes } from "./lib/auditHistory.js";
import { currentDrugCatalog } from "./lib/rx/drugCatalog.js";
import { RX_WEIGHT_MAX_AGE_DAYS } from "./lib/rx/dose.js";
import { attachDoses, clinicalContext, rxProposalSchema } from "./lib/rx/uiContracts.js";
import { createIntegrationProposals, parseIntegrationProposal } from "./lib/integrationProposals.js";
import { canonicalSpecies } from "./lib/rx/species.js";
import { defaultScheduleOf } from "./lib/prescriberGate.js";
import { CONTROLLED_EXPORT_ACTION, MAX_EXPORT_ROWS, controlledLogCsv, parseControlledExportQuery } from "./lib/controlledSubstances.js";
import { CORRECTION_HTTP_ACTION, PrescriptionCorrectionError, parseCorrectionRequest, prescriptionStates } from "./lib/prescriptionCorrections.js";
import { EXPOSITION_CONTENT_TYPE, METRICS_SCOPE, auditTrackerFamilies, collectOperationalGauges, metrics as processMetrics, metricsEnabled, modelAvailability, renderExposition, sourceTimeoutMs } from "./lib/metrics.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function openStream(res, sessionId) {
  res.setHeader("Content-Type", "application/x-ndjson");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Session-Id", sessionId);
  return (obj) => res.write(JSON.stringify(obj) + "\n");
}

export const DEFAULT_LIMITS = {
  maxMessageChars: 4000,
  maxToolCallsPerTurn: 25,
  chatPerWindow: 20,
  uploadPerWindow: 10,
  rateWindowMs: 60 * 1000,
};

const flagged = (record) => findInstructionLike(record).length > 0;

export function createApp({
  dataStore = store,
  getSession = getOrCreateSession,
  rxAgent = defaultRxAgent,
  agentJobs = defaultAgentJobs,
  // #185 HA-09: the K1 provider pool (#214) whose status drives the unavailable banner; null reports nothing down.
  providerPool = defaultProviderPool,
  rxEnablement,
  // #163 MA-32: the draft agents' evaluation gate (lib/eval/specialistReport.js); default: this store's evidence.
  specialistGate,
  rxStatus,
  rxCatalog,
  // #138: when not injected, the manifest is read live: the active database catalog version in a running service.
  catalogManifest,
  catalogDiff,
  catalogFlagsCatalog,
  now = () => Date.now(),
  env = process.env,
  isDraining = () => false,
  trackRequest = () => {},
  // #139: durable session and workflow state in the store's own authority (memory only for authority-less doubles).
  state = dataStore?.authority ? createDurableState({ authority: dataStore.authority }) : createMemoryState({ now }),
  pendingIntakes = createPendingStore({ state }),
  approvals = approvalGate,
  sessions = createSessionRegistry({ idleMs: IDLE_TTL_MS, state }),
  audit = createAudit(),
  limits = DEFAULT_LIMITS,
  // #138: the process roster (the database roster once start() has prepared it).
  veterinarians = processRoster,
  // #138: start()'s reference-data step (database roster import, catalog deploy load, active version installed).
  // Until it succeeds the API and readiness fail closed (503); null for apps that bring their own reference data.
  referenceData = null,
  allowLoopbackOIDCForTests = false,
  workflow,
  // #136: PostgreSQL readiness ({ status, migrationVersion }, or null for SQLite). Defaults to the configured
  // process authority only for the process store; an injected store has no database of its own to report.
  databaseHealth = dataStore === store ? () => databaseReadiness(configuredAuthority()) : async () => null,
  // #178 HA-02: which clock decides leases and expiries, and the sampled database-to-host skew (reported on /health).
  clock = createClockMonitor({ authority: dataStore?.authority, env, log: logError }),
  // #186 OBS-01: the operational metrics recorder (one per process; tests inject their own).
  metrics = processMetrics,
} = {}) {
  // #190 K1: start() requires an explicit VET_MODE. Built in-process without one, the app is development only under the
  // Node test runner and production for any other embedder (F4), which then needs the full staff identity.
  const mode = embeddedMode(env);
  if (mode === "production") assertOperatingMode({ ...env, VET_MODE: mode });
  const trustProxy = resolveTrustProxy(env);
  // #186: refuses an invalid switch or timeout at construction, before anything listens.
  const metricsOn = metricsEnabled(env);
  const metricsTimeoutMs = sourceTimeoutMs(env);
  const { activeDays } = catalogFlagsConfig(env);
  const ageConfig = catalogAgeConfig(env);
  const manifestNow = () => catalogManifest ?? readCatalogManifest();
  const currentCatalog = () => catalogAge({ manifest: manifestNow(), now, ...ageConfig });
  const currentCatalogAge = currentCatalog;
  // In database catalog mode the active version is installed before start() listens (lib/referenceData.js).
  if (!isDatabaseCatalogRequired() || activeCatalog()) {
    const startupCatalog = currentCatalog();
    if (startupCatalog.stale) logError(catalogWarning(startupCatalog));
  }
  const gate = rxEnablement ?? createRxEnablement({ store: dataStore, env });
  const evaluation = specialistGate ?? createSpecialistGate({ store: dataStore, env });
  // The Ask Rx button follows the same gate as the route: deployment switch on AND clinic flag on (#49).
  const rxUiStatus = rxStatus ?? (async () => ({ enabled: rxAgent !== null && (await gate.status()).enabled === true }));
  // Loaded on first use so app construction (and tests that never ask Rx) do not read the catalog.
  const rxCatalogFor = () => rxCatalog ?? currentDrugCatalog();
  const app = express();
  app.set("trust proxy", trustProxy);
  const api = express.Router();
  const identity = createClinicIdentity(env);
  // #25: the retained marker and SQL binding are checked even when VET_CLINIC_ID is absent, so a bound
  // volume can never be served anonymously. Without a configured clinic the check repeats on every use
  // (another process may bind the volume later); a configured clinic's verified binding is cached.
  let clinicBinding;
  const verifyClinicBinding = async () => {
    await assertClinicConfiguration({ dataStore, clinicId: identity.clinicId });
    if (!identity.clinicId) return;
    if (typeof dataStore.bindClinic !== "function") throw new Error("Clinic storage cannot verify its binding");
    await dataStore.bindClinic(identity.clinicId);
  };
  const ensureClinicBinding = () => {
    if (!identity.clinicId) return verifyClinicBinding();
    clinicBinding ??= verifyClinicBinding().catch((error) => { clinicBinding = undefined; throw error; });
    return clinicBinding;
  };
  let flagsStartup;
  let flagsDiff = catalogDiff;
  let flagsDiagnosticLogged = false;
  const ensureCatalogFlags = () => {
    if (typeof dataStore.processCatalogFlags !== "function") return Promise.resolve();
    flagsStartup ??= (async () => {
      await ensureClinicBinding();
      await dataStore.checkReady();
      const { catalogVersion } = manifestNow();
      if (await dataStore.getCatalogFlagsVersion() === catalogVersion) return;
      const diff = flagsDiff === undefined ? readCatalogFlagsDiff() : flagsDiff;
      flagsDiff = diff;
      if (!matchingCatalogDiff(diff, catalogVersion)) {
        if (!flagsDiagnosticLogged) logError("catalog flags: missing or mismatched catalog diff; no version recorded");
        flagsDiagnosticLogged = true;
        return;
      }
      await dataStore.processCatalogFlags({ catalogVersion, diff,
        catalog: catalogFlagsCatalog ?? readFlagsCatalog(), activeDays, now });
    })().catch(error => { flagsStartup = undefined; throw error; });
    return flagsStartup;
  };
  // Durable audit: every append first verifies this volume belongs to the configured clinic.
  const httpAudit = createHttpAudit({ dataStore, diagnostics: audit, beforeAppend: ensureClinicBinding, logError });
  const { record, recordDenial } = httpAudit;
  const { checkHost, checkApi, allowMachine, credentialClients } = createRequestGuard({
    env, audit, recordDenial, now, anonymousActor: () => identity.anonymous(), machineActor: (client) => identity.machine(client),
  });
  const staffOidc = createStaffOidc({ env, identity, audit, record, recordDenial, allowLoopbackOIDCForTests, state });
  if ((identity.clinicId || mode === "production") && !staffOidc) throw new Error("Clinic-scoped web deployments require verified staff OIDC authentication");
  // #48 startup: coordinator-authorized roster linkage and shared decision policy.
  assertPrescriberLinks({ veterinarians, env });
  approvals.configurePrescribers?.({ env, roster: veterinarians });
  const parseBody = express.json({ limit: MAX_UPLOAD_BYTES });
  const get = (route, permissions, ...handlers) => api.get(route, allowMachine(...permissions), ...handlers);
  const post = (route, permissions, ...handlers) => api.post(route, allowMachine(...permissions), parseBody, ...handlers);
  const owner = (res) => {
    if (res.locals.actor?.type === "staff") return `staff:${res.locals.actor.clinicId}:${res.locals.actor.id}`;
    return res.locals.machineClient ? `machine:${res.locals.machineClient.id}` : "browser";
  };

  // Audit events carry only trusted server context: the authenticated actor and this request's ID.
  // Before the API actor middleware runs (e.g. body parsing), fall back to the trusted transport identity.
  const actorFor = (res) => res.locals.actor ?? (res.locals.machineClient ? identity.machine(res.locals.machineClient) : identity.anonymous());
  const eventFor = (res, { metadata, ...fields }) => ({
    actor: actorFor(res), requestId: res.locals.requestId, ...fields, metadata: { source: "http", ...metadata },
  });
  // Every refused API request (validation, media type, size, session, rate limit, unknown route)
  // is durably recorded, one event per request, before the unchanged refusal is sent.
  const rejectRequest = async (res, status, body, reason) => {
    await recordDenial(eventFor(res, { action: "request_rejected", outcome: "denied", metadata: { reason, status } }));
    return res.set("Cache-Control", "no-store").status(status).json(body);
  };
  const unavailable = (res) => res.set("Cache-Control", "no-store").status(503).json(AUDIT_UNAVAILABLE);
  const internalError = (res) => res.status(500).json({ error: "Internal server error" });
  // Commits the exact returned scope; resolves false when nothing durable was written.
  const disclose = async (res, { action, target, rows, idOf = (row) => row.id, metadata }) => {
    const ids = rows.map(idOf);
    return Boolean(await record(eventFor(res, {
      action, outcome: "success", target,
      scope: { recordIds: ids, count: ids.length, truncated: ids.length > MAX_SCOPE_IDS || ids.some((id) => typeof id !== "string") },
      metadata,
    })));
  };
  // Collection reads return at most one durable scope (100 rows) per request; X-Next-Offset pages the rest.
  const sendPage = async (req, res, rows, { action, target, project = (row) => row, metadata }) => {
    let page;
    try {
      page = pageOf(rows, { offset: req.query.offset });
    } catch (err) {
      return rejectRequest(res, err.status ?? 400, { error: err.message }, "invalid");
    }
    const body = page.items.map(project);
    const committed = await disclose(res, {
      action, target, rows: page.items,
      metadata: { ...metadata, totalCount: page.total, offset: page.offset, returnedCount: body.length },
    });
    if (!committed) return unavailable(res);
    res.set("X-Total-Count", String(page.total));
    if (page.nextOffset !== null) res.set("X-Next-Offset", String(page.nextOffset));
    return res.json(body);
  };
  const recordFailure = (res, fields) => record(eventFor(res, { outcome: "failure", ...fields }));


  const rateKeyFor = (req, res) => {
    const actor = res.locals.actor;
    if (actor?.type === "staff") return `actor:${actor.id}`;
    if (res.locals.machineClient) return `client:${res.locals.machineClient.id}`;
    return `ip:${req.ip}`;
  };
  // #139: windows are shared through the durable state; scope keeps each limiter's windows apart.
  const rateLimit = (limit, scope) => createRateLimiter({ limit, windowMs: limits.rateWindowMs, keyFor: rateKeyFor, state, scope });
  // lib/rateLimiter.js answers 429 itself; capture its decision so the refusal is recorded first.
  const recordedLimit = (limiter) => async (req, res, next) => {
    let allowed = false;
    const refusal = { headers: {} };
    try {
      await limiter(req, {
      locals: res.locals,
      set(name, value) { refusal.headers[name] = value; return this; },
      status(code) { refusal.status = code; return this; },
      json(body) { refusal.body = body; return this; },
      }, () => { allowed = true; });
    } catch {
      return res.set("Cache-Control", "no-store").status(503).json({ error: "Service temporarily unavailable" });
    }
    if (allowed) return next();
    res.set(refusal.headers);
    return rejectRequest(res, refusal.status ?? 429, refusal.body ?? { error: "Too many requests" }, "rate_limited");
  };
  const chatLimiter = recordedLimit(rateLimit(limits.chatPerWindow, "chat"));
  const uploadLimiter = recordedLimit(rateLimit(limits.uploadPerWindow, "upload"));

  // check is sessions.touch (refreshes the idle timer) or sessions.has.
  const requireSession = (check) => async (req, res, next) => {
    let known = false;
    try { known = await check(req.body?.sessionId ?? req.query.sessionId, owner(res)); }
    catch { return res.set("Cache-Control", "no-store").status(503).json({ error: "Service temporarily unavailable" }); }
    if (known) return next();
    return rejectRequest(res, 403, {
      code: "SESSION_UNAVAILABLE",
      error: "Unknown or expired session; request one from POST /api/session",
    }, "session");
  };
  const activeSession = requireSession(sessions.touch);
  const knownSession = requireSession(sessions.has);

  // #17: each agent turn is a durable workflow run executed by the agent principal for the trusted
  // initiator, caused by the turn's own durable HTTP event. Tool calls inside it are traced by the session tools.
  const turnWorkflow = workflow ?? createWorkflowAudit({
    dataStore, executor: agentExecutor(identity.clinicId), beforeAppend: ensureClinicBinding, diagnostics: logError,
  });
  const startTurnRun = async (res, source, turnEvent) => {
    try {
      return await turnWorkflow.startRun({ initiator: actorFor(res), source, causationId: turnEvent.eventId });
    } catch {
      return null;
    }
  };
  async function modelStaffNames() {
    try { return (await veterinarians.list()).map(({ name }) => name); }
    catch { return []; }
  }
  // Runs one turn inside its workflow run and always records how the run ended (never throws for audit).
  async function runTurn(run, getTurnSession, prompt, send, audited, stats = { toolCalls: 0 }) {
    let outcome = "success";
    let reason;
    let session;
    try {
      session = await getTurnSession();
      await streamTurn(session, prompt, send, audited, stats);
    } catch (err) {
      outcome = "failure";
      reason = err.code === "TOOL_LIMIT" ? "tool_limit" : err.code === "PROVIDER_UNAVAILABLE" ? "provider_unavailable" : "agent_error";
      throw err;
    } finally {
      // #214: the model that served the turn (provider and model ids only), when one did.
      await turnWorkflow.endRun(run, { outcome, ...(reason ? { reason } : {}), toolCount: stats.toolCalls, served: session?.servedModel ?? null })
        .catch((error) => logError(`workflow: run end not recorded (${reasonFor(error)})`));
      // #188 OBS-03: the stream already answered 200, so the turn's own outcome is what availability counts.
      try { metrics.observeAgentTurn?.({ source: audited?.source, outcome: outcome === "success" ? "success" : reason }); }
      catch { /* metrics never change a response */ }
    }
  }

  // #185 HA-09 (K3): when no provider can serve, staff see the pool's message with its code, and the outage is audited
  // value-free (source and reason only). Other turn failures use the shared formatter.
  const recordOutage = (res, source, target = { type: "agent_session" }) => recordFailure(res, {
    action: "agent.provider_unavailable", target, metadata: { source, reason: "provider_unavailable" } }).catch(() => null);
  const turnError = async (err, res, source) => {
    if (!isProviderUnavailable(err)) {
      const message = publicMessage(err, "The assistant could not finish this request. Try again.", {
        context: source === "intake" ? "intake turn failed" : "agent turn failed",
        correlationId: res.locals.requestId, log: logError,
      });
      return { type: "error", message };
    }
    await recordOutage(res, source);
    return { type: "error", message: PROVIDER_UNAVAILABLE_MESSAGE, code: PROVIDER_UNAVAILABLE };
  };
  const busy = (res) => rejectRequest(res, 409, { code: "SESSION_BUSY", error: "The assistant is still answering your previous message. Wait for it to finish." }, "conflict");

  // #180 HA-04 (AC1): one turn per session across replicas, as a durable lease in the clinic authority
  // (lib/turnLeases.js). The lease also checks, in its own transaction, that the session belongs to the caller when
  // the session registry lives in that same authority. Authority-less app doubles keep the in-process MA-29 lock.
  const turnLocks = dataStore?.authority
    ? createTurnLeases({ authority: dataStore.authority, ttlMs: leaseMsFrom(env.VET_TURN_LEASE_MS, DEFAULT_TURN_LEASE_MS), diagnostics: logError })
    : createMemoryTurnLeases();
  const leaseChecksOwner = Boolean(dataStore?.authority) && sessions.storedIn === dataStore.authority;
  // #180 (AC2, AC3): the typed conversation handover (lib/chatTranscripts.js, docs/devops/chat-transcripts.md).
  const transcripts = dataStore?.authority ? createTranscripts({ authority: dataStore.authority, retentionMs: retentionMsFrom(env) }) : null;
  // The last transcript turn whose model session this process holds, per <context>:<sessionId>. A process that never
  // served the session (a survivor, a restart, a replacement) has none and rebuilds from the transcript. Entries expire
  // with the model session's idle TTL (lib/agentSession.js), so the map stays bounded.
  // Pruned independently of use: a timer drops entries idle past the model session's TTL (an abandoned session never
  // comes back to evict itself), and the map is capped (oldest first), so it stays bounded either way.
  const hosted = new Map();
  const HOSTED_MAX = 10_000;
  const hostedTurn = (key) => {
    const entry = hosted.get(key);
    if (!entry) return 0;
    if (Date.now() - entry.at > IDLE_TTL_MS) { hosted.delete(key); return 0; }
    return entry.turn;
  };
  const hostTurn = (key, turn) => {
    hosted.delete(key);
    hosted.set(key, { turn, at: Date.now() });
    while (hosted.size > HOSTED_MAX) hosted.delete(hosted.keys().next().value);
  };
  const pruneHosted = () => { const cutoff = Date.now() - IDLE_TTL_MS; for (const [key, entry] of hosted) if (entry.at <= cutoff) hosted.delete(key); };
  setInterval(pruneHosted, Math.min(IDLE_TTL_MS, 10 * 60 * 1000)).unref();
  const sessionRefused = (res) => rejectRequest(res, 403, { code: "SESSION_UNAVAILABLE", error: "Unknown or expired session; request one from POST /api/session" }, "session");
  const localTurns = new Set();
  let closingTurns = false;
  // Takes the session's turn lease (busy: 409). The handle's onLost aborts the running model turn.
  async function takeTurn(res, context, sessionId) {
    const turn = { handle: null, session: null, ownerKey: owner(res), key: `${context}:${sessionId}` };
    try {
      turn.handle = await turnLocks.acquire(context, sessionId, {
        owner: leaseChecksOwner ? turn.ownerKey : undefined,
        onLost: () => { try { turn.session?.abort?.(); } catch { /* already finished */ } },
      });
    } catch (error) {
      if (error?.code === "SESSION_UNAVAILABLE") { await sessionRefused(res); return null; }
      if (error instanceof TypeError) { await rejectRequest(res, 400, { error: "Invalid sessionId" }, "invalid"); return null; }
      await unavailable(res);
      return null;
    }
    if (!turn.handle) { await busy(res); return null; }
    let releasing;
    turn.release = () => (releasing ??= turn.handle.release().finally(() => localTurns.delete(turn)));
    if (closingTurns) { await turn.release(); return null; }
    localTurns.add(turn);
    return turn;
  }
  // When this process does not hold the newest turns of the conversation, the handover note for them. The read is
  // audited (value free) before anything recovered reaches the model or the stream; false when it cannot be.
  async function recoveryFor(res, turn, context, sessionId) {
    if (!transcripts) return null;
    let transcript;
    try { transcript = await transcripts.read({ context, sessionId, owner: turn.ownerKey }); } catch { return false; }
    const since = hostedTurn(turn.key);
    turn.since = Math.max(since, transcript?.turn ?? 0);
    if (!transcript || transcript.turn <= since) return null;
    let pending = [];
    try { pending = await approvals.list(sessionId); } catch { pending = []; }
    const note = recoveryContext({ transcript, sinceTurn: since, pending });
    if (!note) return null;
    const committed = await record(eventFor(res, {
      action: "agent_session.recovered", outcome: "success", target: { type: "agent_session" },
      metadata: { source: context, recordCount: transcript.entries.filter((entry) => entry.turn > since).length },
    }));
    return committed ? note : false;
  }
  // The turn's transcript entries; fenced by its lease, and never fatal to the answer itself.
  async function beginTranscript(turn, context, sessionId, entry) {
    if (!transcripts) return;
    try { turn.number = await transcripts.beginTurn(turn.handle, { context, sessionId, owner: turn.ownerKey, ...entry }); }
    catch (error) { if (!isTurnFenced(error)) logError("transcript: turn not recorded (storage_unavailable)"); }
  }
  async function endTranscript(turn, context, sessionId, { outcome, tools }) {
    if (turn.number) {
      await transcripts.endTurn(turn.handle, { context, sessionId, owner: turn.ownerKey, turn: turn.number, outcome, tools: [...tools] })
        .catch((error) => { if (!isTurnFenced(error)) logError("transcript: turn end not recorded (storage_unavailable)"); });
    }
    if (turn.session && !turn.handle.lost) hostTurn(turn.key, turn.number ?? turn.since ?? 0);
  }

  // Streams one agent turn: scrubs text, audits tool calls, and aborts the
  // turn once it uses more tools than allowed.
  async function streamTurn(session, prompt, send, audited, stats = {}) {
    const scrubber = createStreamScrubber();
    const sendText = (delta) => delta && send({ type: "text", delta });
    let toolCalls = 0;
    const stop = createStopTracker();
    const meter = createBudgetMeter(agentRegistry.get("clinic").budget);

    const unsubscribe = session.subscribe((event) => {
      if (!meter.exceeded && meter.observe(event)) session.abort();
      stop.observe(event);
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        sendText(scrubber.push(event.assistantMessageEvent.delta));
      } else if (event.type === "tool_execution_start") {
        // #245: the shared sink logs tool identity and reviewed field names and counts only, never argument values.
        audit.toolCall({ tool: event.toolName, args: event.args, ...audited });
        stats.tools?.add(event.toolName); // #180: tool NAMES for the typed transcript (allowlisted there)
        send({ type: "tool_start", toolName: event.toolName });
        stats.toolCalls = ++toolCalls;
        if (toolCalls === limits.maxToolCallsPerTurn + 1) session.abort();
      } else if (event.type === "tool_execution_end") {
        send({ type: "tool_end", toolName: event.toolName, isError: event.isError });
      }
    });

    const tooManyToolCalls = () => toolCalls > limits.maxToolCallsPerTurn;
    try {
      await session.prompt(prompt);
    } catch (err) {
      if (!tooManyToolCalls() && !meter.exceeded) throw err;
    } finally {
      unsubscribe();
    }
    sendText(scrubber.flush());
    if (tooManyToolCalls()) {
      throw Object.assign(new Error(`Stopped: the agent tried to use more than ${limits.maxToolCallsPerTurn} tools in one turn`), { code: "TOOL_LIMIT", expose: true });
    }
    if (meter.exceeded) throw Object.assign(new BudgetExceeded(meter.exceeded), { message: "Stopped: the agent reached its budget for one turn", expose: true });
    if (stop.failed) throw Object.assign(new Error("The assistant's model request failed. Nothing more was done; try again."), { code: "MODEL_FAILED", expose: true });
  }

  // #191 SEC-03b: the browser response policy comes first so every response, including refusals and errors, has it.
  app.use(securityHeadersMiddleware());
  app.use((_req, res, next) => { res.locals.requestId = randomUUID(); next(); });
  // #186 OBS-01: every finished response is counted by its registered route template (req.route after dispatch),
  // never by its raw path or query; a request no route matched is the fixed "unmatched" bucket.
  app.use((req, res, next) => {
    const started = performance.now();
    res.once("finish", () => {
      const template = req.route ? (Array.isArray(req.route.path) ? req.route.path.join("|") : req.route.path) : null;
      const route = typeof template === "string" ? `${req.baseUrl ?? ""}${template}` : null;
      try { metrics.observeHttp({ method: req.method, route, status: res.statusCode, durationMs: performance.now() - started }); }
      catch { /* metrics never change a response */ }
    });
    next();
  });
  app.use((req, res, next) => {
    if (isDraining()) {
      const probe = (req.method === "GET" || req.method === "HEAD") && ["/health", "/readyz", "/livez"].includes(req.path);
      res.set("Connection", "close");
      if (probe) return next();
      return res.set("Cache-Control", "no-store").status(503).json({
        code: "REPLICA_DRAINING", error: "This server is restarting. Try again.",
      });
    }
    trackRequest(res);
    return next();
  });
  app.use(checkHost);
  app.get("/livez", (_req, res) => res.set("Cache-Control", "no-store").json({ status: "ok" }));

  // /health remains a readiness alias for existing deployment probes.
  // Readiness includes the durable audit authority: without it no protected read can succeed.
  // #136: with PostgreSQL the database (connectivity and migration version) is checked first and reported.
  let reportsDatabase = false;
  const unavailableDatabase = () => (reportsDatabase ? { status: "unavailable", migrationVersion: null } : null);
  const checkStorage = async () => {
    const database = await databaseHealth();
    if (database) reportsDatabase = true;
    if (database && database.status !== "ok") throw Object.assign(new Error("Database unavailable"), { database });
    try {
      await checkStoreAndAudit();
    } catch (error) {
      // The database itself answered; report its own state with the failure of the later checks.
      throw Object.assign(new Error("Storage unavailable", { cause: error }), { database });
    }
    return database;
  };
  const checkStoreAndAudit = async () => {
    await ensureClinicBinding();
    await referenceData?.();
    await ensureCatalogFlags();
    if (dataStore.checkReady) await dataStore.checkReady();
    else await Promise.all([dataStore.listPatients(), dataStore.listVisits()]);
    if (typeof dataStore.appendAuditEvent !== "function" || typeof dataStore.getAuditHealth !== "function") throw new Error("Audit storage unavailable");
    const health = await dataStore.getAuditHealth();
    if (health && (health.ok === false || health.healthy === false || (health.status !== undefined && !["ok", "healthy", "ready"].includes(health.status)))) {
      throw new Error("Audit storage unavailable");
    }
  };
  let checkingStorage;
  app.get(["/health", "/readyz"], async (req, res) => {
    res.set("Cache-Control", "no-store");
    // Only { status, migrationVersion } is ever added, and only for PostgreSQL; never details or error text.
    // #178: /health also reports the database clock ({ source, skewMs }) on PostgreSQL; skew never fails readiness.
    const clockStatus = req.path === "/health" ? clock.status() : null;
    const withClock = (body) => (clockStatus?.source === "database" ? { ...body, clock: clockStatus } : body);
    const withDatabase = (body, database) => withClock(database ? { ...body, database } : body);
    // #138: before the active database catalog is installed there is no catalog to report (and the probe is 503).
    const currentCatalog = () => { try { return currentCatalogAge(); } catch { return null; } };
    if (isDraining()) return res.status(503).json(withDatabase({ status: "unavailable", catalog: currentCatalog() }, unavailableDatabase()));
    checkingStorage ??= Promise.resolve().then(checkStorage)
      .then((database) => ({ ready: true, database }), (error) => ({ ready: false, database: error?.database ?? unavailableDatabase() }))
      .finally(() => { checkingStorage = undefined; });
    let timer;
    try {
      const { ready, database } = await Promise.race([
        checkingStorage,
        new Promise((resolve) => { timer = setTimeout(() => resolve({ ready: false, database: unavailableDatabase() }), 1000); }),
      ]);
      if (!ready || isDraining()) {
        return res.status(503).json(withDatabase({ status: "unavailable", catalog: currentCatalog() }, ready ? unavailableDatabase() : database));
      }
      return res.json(withDatabase({ status: "ok", catalog: currentCatalog() }, database));
    } finally {
      clearTimeout(timer);
    }
  });

  if (staffOidc) {
    app.get("/auth/login", (req, res) => staffOidc.login(req, res));
    app.get("/auth/callback", (req, res) => staffOidc.callback(req, res));
    app.get("/", async (req, res, next) => (await staffOidc.actorFor(req)).type === "staff" ? next() : res.redirect(302, "/auth/login"));
  }

  // #186 OBS-01: GET /api/metrics, the Prometheus scrape (docs/devops/metrics.md). It is registered only when
  // VET_METRICS_ENABLED=true; otherwise it is an unknown route (404). Successful scrapes are not audited because the
  // exposition carries no records or identifiers, only bounded labels.
  // The machine path runs here, after the same request guard (host, origin and bearer checks) and before the clinic
  // binding and readiness middleware. A metrics-read client can still scrape during a storage outage and see the
  // process counters and vet_metrics_source_up 0. Durable clinic gauges still wait for the clinic binding check
  // (ensureClinicBinding, coalesced and bounded by the source timeout): a misbound volume reports none of its counts.
  // Every other caller continues to the API chain and the staff path below.
  const metricsInflight = new Map(); // single flight per durable source across scrapes (lib/metrics.js)
  const scrapeMetrics = async (_req, res) => {
    let durable;
    let expiry;
    try {
      [durable, expiry] = await Promise.all([
        collectOperationalGauges({
          authority: dataStore?.authority, store: dataStore, clinicId: identity.clinicId,
          catalog: () => currentCatalogAge(), timeoutMs: metricsTimeoutMs, now, inflight: metricsInflight,
          // #188 OBS-03: whether this process's provider pool could serve now (vet_model_available); no pool, no sample.
          models: providerPool ? async () => modelAvailability(await providerPool.status()) : null,
          // Durable clinic gauges only once this volume is verified for the configured clinic (bounded, coalesced).
          binding: ensureClinicBinding,
        }),
        collectCredentialExpiry({ clients: credentialClients, env, now }),
      ]);
    } catch {
      return res.set("Cache-Control", "no-store").status(503).json({ error: "Service temporarily unavailable" });
    }
    // #249: each scrape also runs one bounded tracker sweep, so a quiet process still evicts expired windows.
    let tracker;
    try { audit.sweepTracker?.(); tracker = audit.trackerStats?.(); } catch { /* metrics never change a response */ }
    res.set({ "Cache-Control": "no-store", "Content-Type": EXPOSITION_CONTENT_TYPE, "X-Content-Type-Options": "nosniff" });
    return res.send(renderExposition([...metrics.families(), ...durable, expiry, ...auditTrackerFamilies(tracker)]));
  };
  if (metricsOn) {
    app.get("/api/metrics", checkApi, (req, res, next) => (res.locals.machineClient?.permissions?.has(METRICS_SCOPE) ? scrapeMetrics(req, res) : next()));
  }

  api.use(checkApi);
  api.use(async (_req, res, next) => {
    try {
      await ensureClinicBinding();
      await referenceData?.();
      await ensureCatalogFlags();
      res.locals.actor = res.locals.machineClient ? identity.machine(res.locals.machineClient) : identity.anonymous();
      if (staffOidc) return staffOidc.authenticate(_req, res, next);
      return next();
    } catch {
      return res.set("Cache-Control", "no-store").status(503).json({ error: "Clinic storage unavailable" });
    }
  });
  app.use("/api", api);
  app.use(express.static(path.join(__dirname, "public"), {
    setHeaders(res, file) {
      if (file.endsWith(".html") || file.endsWith(".js")) res.setHeader("Cache-Control", "no-cache");
    },
  }));

  // Medical-director controls use trusted OIDC roles, never body-supplied actors.
  const rxAdmin = async (req, res, next) => {
    if (actorFor(res)?.type === "staff" && actorFor(res).role === "admin") return next();
    await httpAudit.record(eventFor(res, { action: "rx.enablement", outcome: "denied",
      target: { type: "feature", id: "rx-recommendation" } }));
    return res.status(403).json({ error: "Administrator role required" });
  };
  get("/admin/rx-recommendation", [], rxAdmin, async (_req, res) => res.json(await gate.status()));
  api.put("/admin/rx-recommendation", allowMachine(), parseBody, rxAdmin, async (req, res) => {
    if (typeof req.body?.enabled !== "boolean" || Object.keys(req.body).some(key => key !== "enabled")) {
      return rejectRequest(res, 400, { error: "enabled must be a boolean" }, "invalid_request");
    }
    try { res.json(await gate[req.body.enabled ? "enable" : "disable"]({ actor: actorFor(res) })); }
    catch (error) { if (error.status === 409 || error.status === 403) return res.status(error.status).json({ error: error.message }); throw error; }
  });

  // --- MA-15/16: event-triggered, draft-only agents ---
  const triggered = agentRegistry.ids.map((id) => agentRegistry.get(id)).filter((agent) => agent.triggers.length);
  // #58 MA-16: the environment kill switch beats every clinic setting, including for an agent runner passed in.
  const killSwitch = agentKillSwitch(env);
  // #163 MA-32: enabled also needs current evidence for the pinned model; evaluation says which, value-free.
  const evaluationOf = async (id) => {
    try { const { eligible, reason } = await evaluation.status(id); return { eligible: eligible === true, reason: eligible === true ? null : reason ?? "evaluation_required" }; }
    catch { return { eligible: false, reason: "evaluation_required" }; }
  };
  const agentView = async (id, clinicState) => {
    const { state, cause } = effectiveAgentState(clinicState, { killSwitch });
    const evaluated = await evaluationOf(id);
    return { state, clinicState, cause, enabled: agentJobs !== null && state === "on" && evaluated.eligible, evaluation: evaluated };
  };
  get("/agents", [], async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const pauseAvailable = await dataStore.agentPauseAvailable?.() ?? true;
      return res.json({ deployed: agentJobs !== null || killSwitch, killSwitch, pauseAvailable, agents: await Promise.all(triggered.map(async ({ id, displayName, triggers }) =>
        ({ id, displayName, triggers, ...await agentView(id, await dataStore.getAgentState(id)) }))) });
    } catch { return unavailable(res); }
  });
  // #185 HA-09 (K3): what the unavailable banner polls. Value-free: provider names and breaker states, and the reason
  // code for an administrator only. Without a pool (before #214's is wired in) nothing is reported down.
  get("/agents/status", [], async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (!providerPool) return res.json({ available: true, providers: [] });
    let status;
    try { status = await providerPool.status(); } catch { return unavailable(res); }
    const admin = actorFor(res)?.type === "staff" && actorFor(res).role === "admin";
    return res.json({ available: status?.available === true, providers: (status?.providers ?? []).map(({ provider, state, since, reason }) =>
      ({ provider, state, since: since ?? null, ...(admin ? { reason: reason ?? null } : {}) })) });
  });
  // #58 MA-16: { state: "off" | "on" | "paused", reason: <closed code> }. The answer gives the clinic setting and the
  // state that admission actually follows (off with cause kill_switch while the kill switch is on).
  api.put("/agents/:id", allowMachine(), parseBody, async (req, res) => {
    let change;
    try { change = validateSwitchChange(req.body); } catch (err) { return rejectRequest(res, 400, { error: err.message }, "invalid_request"); }
    try {
      // #163 MA-32: switching a draft agent on needs a passing live report for the pinned model and current behaviour.
      // A non-admin is refused by the store (403) before evidence matters; off and paused are always allowed.
      const actor = actorFor(res);
      const mayDecide = !(actor?.type === "staff" && actor.role !== "admin");
      if (change.state === "on" && mayDecide && triggered.some(({ id }) => id === req.params.id)) {
        const evaluated = await evaluationOf(req.params.id);
        if (!evaluated.eligible) {
          const previousState = await dataStore.getAgentState(req.params.id);
          // The same value-free event as the store's own switch audit (lib/store.js setAgentState), written before the refusal.
          await dataStore.appendAuditEvent({ action: "agent.switch", outcome: "denied", actor, target: { type: "agent", id: req.params.id },
            ...(res.locals.requestId ? { requestId: res.locals.requestId } : {}),
            metadata: { decision: "approve", agentState: "on", previousState, switchReason: change.reason, reason: "not_evaluated" } });
          return res.status(409).json({ error: "A passing live evaluation report for the pinned model and current behaviour is required", code: "evaluation_required", reason: evaluated.reason });
        }
      }
      const { previousState } = await dataStore.setAgentState(req.params.id, change.state, { actor, reason: change.reason, requestId: res.locals.requestId });
      return res.json({ id: req.params.id, previousState, ...await agentView(req.params.id, change.state) });
    } catch (err) {
      if (err.expose) return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
      return unavailable(res);
    }
  });
  get("/visits/:id/agent-runs", [], async (req, res) => {
    let runs;
    try { runs = agentJobs ? await agentJobs.list(req.params.id) : []; } catch { return unavailable(res); }
    return sendPage(req, res, runs, { action: "agent_runs_read", target: { type: "visit", id: req.params.id } });
  });
  post("/visits/:id/agent-runs", [], chatLimiter, async (req, res) => {
    if (typeof req.body?.agentId !== "string" || Object.keys(req.body).length !== 1) return rejectRequest(res, 400, { error: "agentId is required" }, "invalid_request");
    // #58 MA-16: a disabled agent (kill switch, no runner in this deployment, or off/paused for the clinic) is a 409.
    if (!agentJobs || killSwitch) {
      if (!triggered.some(({ id }) => id === req.body.agentId)) return rejectRequest(res, 404, { error: "Unknown agent" }, "not_found");
      const { status, body } = AGENT_DISABLED(req.body.agentId, "off");
      return rejectRequest(res, status, body, "permission_denied");
    }
    try {
      return res.status(202).json(await agentJobs.request({
        agentId: req.body.agentId, visitId: req.params.id, actor: actorFor(res),
        requestId: res.locals.requestId, staffSessionId: res.locals.authSessionId,
      }));
    } catch (err) {
      if (err.code === "agent_disabled") { const { status, body } = AGENT_DISABLED(err.agentId, err.state); return rejectRequest(res, status, body, "permission_denied"); }
      if (err.status === 503) return unavailable(res);
      if (err.expose) return rejectRequest(res, err.status, { error: err.message }, err.status === 404 ? "not_found" : "permission_denied");
      return unavailable(res);
    }
  });
  get("/fee-schedule", [], async (_req, res) => {
    try { return res.set("Cache-Control", "no-store").json(await readFeeSchedule()); }
    catch (error) {
      logHiddenError(error, { context: "fee schedule read", correlationId: res.locals.requestId, log: logError });
      return res.status(500).json({ error: "The fee schedule could not be read" });
    }
  });

  // The only source of session ids. Passing a still-valid id resumes it.
  if (staffOidc) post("/logout", [], (req, res) => staffOidc.logout(req, res));
  post("/session", ["chat", "upload"], async (req, res) => {
    const requested = req.body?.sessionId;
    try {
      res.json({ sessionId: await sessions.touch(requested, owner(res)) ? requested : await sessions.issue(owner(res)) });
    } catch {
      res.set("Cache-Control", "no-store").status(503).json({ error: "Service temporarily unavailable" });
    }
  });

  // Staff UI capabilities and propose-client identity discovery; machine scopes grant no staff capabilities.
  // #190: the operating mode, for the UI's development banner. Nothing else about the configuration is disclosed.
  get("/config", [], (_req, res) => res.set("Cache-Control", "no-store").json({ mode }));

  get("/me", ["propose"], (_req, res) => {
    const actor = res.locals.actor;
    const staff = actor?.type === "staff";
    res.set("Cache-Control", "no-store").json({
      role: staff ? actor.role : null,
      ...(res.locals.machineClient ? { integration: { id: res.locals.machineClient.id, clinicId: identity.clinicId } } : {}),
      capabilities: {
        auditRead: staff && auditPermission(res.locals, "read"),
        auditExport: staff && auditPermission(res.locals, "export"),
      },
    });
  });

  // --- Read-only data views (bypass the agent; safe direct reads for the UI) ---

  get("/patients", ["read"], async (req, res) => {
    let patients;
    try {
      patients = await dataStore.listPatients();
    } catch {
      await recordFailure(res, { action: "patient_list_read", target: { type: "patient" }, metadata: { reason: "error" } });
      return internalError(res);
    }
    return sendPage(req, res, patients, {
      action: "patient_list_read", target: { type: "patient" }, project: (p) => ({ ...summarizePatient(p), flagged: flagged(p), isActive: p.isActive !== false }), // #74: hides Ask Rx
    });
  });

  // The only way to see owner phone/email/address; it never passes through the model.
  get("/patients/:id/contact", ["contact"], async (req, res) => {
    let patient;
    try {
      patient = await dataStore.findPatient({ id: req.params.id });
    } catch {
      await recordFailure(res, { action: "patient_contact_read", target: { type: "patient", id: req.params.id }, metadata: { reason: "error" } });
      return internalError(res);
    }
    if (!patient) {
      // A miss discloses nothing but is still sensitive-access evidence.
      await recordFailure(res, { action: "patient_contact_read", target: { type: "patient", id: req.params.id }, metadata: { reason: "not_found", status: 404 } });
      return res.status(404).json({ error: "Patient not found" });
    }
    const body = { id: patient.id, owner: patient.owner };
    if (!await disclose(res, { action: "patient_contact_read", target: { type: "patient", id: patient.id }, rows: [patient], metadata: { fields: ["owner"] } })) {
      return unavailable(res);
    }
    return res.json(body);
  });

  get("/visits", ["read"], async (req, res) => {
    const { patientId } = req.query;
    if (patientId !== undefined && (typeof patientId !== "string" || patientId.length > 128)) {
      return rejectRequest(res, 400, { error: "patientId must be a single identifier" }, "invalid");
    }
    let visits;
    try {
      visits = await dataStore.listVisits();
    } catch {
      await recordFailure(res, { action: "visit_list_read", target: { type: "visit" }, metadata: { reason: "error" } });
      return internalError(res);
    }
    const filtered = patientId ? visits.filter((v) => v.patientId === patientId) : visits;
    return sendPage(req, res, filtered, {
      action: "visit_list_read", target: { type: "visit" }, project: (v) => ({ ...v, flagged: flagged(v) }),
      metadata: patientId ? { filter: ["patientId"] } : {},
    });
  });

  // Only errors flagged `expose` show their message to the client; everything else is logged and sent generically.
  const failVeterinarianRequest = (res, err) => {
    if (err.cause || !err.expose) {
      logHiddenError(err, { context: "veterinarians", correlationId: res.locals.requestId, log: logError });
    }
    res.status(err.status ?? 500).json({ error: err.expose ? err.message : "Internal server error" });
  };

  get("/veterinarians", ["read"], async (req, res) => {
    let roster;
    try {
      roster = await veterinarians.list();
    } catch (err) {
      await recordFailure(res, { action: "veterinarian_list_read", target: { type: "veterinarian" }, metadata: { reason: "error" } });
      return failVeterinarianRequest(res, err);
    }
    // DEA registrations (#51) are prescribing credentials, not directory data: never sent to clients.
    return sendPage(req, res, roster, { action: "veterinarian_list_read", target: { type: "veterinarian" },
      project: ({ deaRegistration: _dea, deaExpiresAt: _expires, ...vet }) => vet });
  });

  // --- #138 DB-05: roster administration. Clinic administrators only (trusted OIDC role, never a machine client).
  // Every change is audited by the roster store in the same transaction (field names only; DEA masked). No deletes. ---
  const rosterTarget = { type: "veterinarian" };
  const rosterDenied = (res, status, reason) => recordDenial(eventFor(res, { action: ROSTER_ADMIN_ACTION, outcome: "denied", target: rosterTarget,
    metadata: { reason, status } }));
  const rosterAdmin = async (_req, res, next) => {
    const actor = actorFor(res);
    if (!res.locals.machineClient && actor?.type === "staff" && actor.role === "admin") return next();
    await rosterDenied(res, 403, "permission_denied");
    return res.set("Cache-Control", "no-store").status(403).json({ error: "Administrator role required" });
  };
  // Only the store's own exposed messages (which never carry submitted values) reach the client.
  const rosterFailure = async (res, error) => {
    res.set("Cache-Control", "no-store");
    const status = error?.expose && Number.isInteger(error.status) ? error.status : null;
    if (status === 400) return rejectRequest(res, 400, { error: error.message }, "invalid");
    if (status === 403 || status === 404 || status === 409) {
      const reason = { 403: "permission_denied", 404: "not_found", 409: "conflict" }[status];
      if (!(await recordFailure(res, { action: ROSTER_ADMIN_ACTION, target: rosterTarget, metadata: { reason, status } }))) return unavailable(res);
      return res.status(status).json({ error: error.message });
    }
    logError(`roster: request failed (${reasonFor(error)})`);
    await recordFailure(res, { action: ROSTER_ADMIN_ACTION, target: rosterTarget, metadata: { reason: "error", status: 503 } });
    return unavailable(res);
  };
  const rosterContext = (res) => ({ actor: actorFor(res), requestId: res.locals.requestId });
  get("/admin/veterinarians", [], rosterAdmin, async (req, res) => {
    res.set("Cache-Control", "no-store");
    let rows;
    try { rows = await veterinarians.listAll(); } catch (error) { return rosterFailure(res, error); }
    return sendPage(req, res, rows, { action: "clinic.veterinarian.list_read", target: rosterTarget });
  });
  post("/admin/veterinarians", [], rosterAdmin, async (req, res) => {
    try { return res.set("Cache-Control", "no-store").status(201).json(await veterinarians.create(req.body, rosterContext(res))); }
    catch (error) { return rosterFailure(res, error); }
  });
  post("/admin/veterinarians/:id", [], rosterAdmin, async (req, res) => {
    const { expectedRevision, ...patch } = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : { invalid: true };
    try { return res.set("Cache-Control", "no-store").json(await veterinarians.update(req.params.id, patch, { ...rosterContext(res), expectedRevision })); }
    catch (error) { return rosterFailure(res, error); }
  });
  // Hard deletes are never allowed (deactivate instead); the refusal is durable evidence like any other denial.
  api.delete("/admin/veterinarians/:id", allowMachine(), async (_req, res) => {
    await rosterDenied(res, 405, "invalid_request");
    return res.set("Cache-Control", "no-store").set("Allow", "GET, POST").status(405).json({ error: "Veterinarians cannot be deleted; deactivate instead" });
  });

  // --- Staff action: picking a vet in the UI is human-initiated, so it skips the agent and the approval gate ---

  post("/patients/:id/assign-veterinarian", ["assignment"], async (req, res) => {
    // The store transaction records the successful change (with this request ID); HTTP adds
    // no duplicate success event, only a durable failure outcome.
    try {
      res.json(await assignVeterinarian({
        dataStore, roster: veterinarians, patientId: req.params.id, input: req.body,
        context: { source: "ui", actor: res.locals.actor, requestId: res.locals.requestId },
      }));
    } catch (err) {
      const recorded = await recordFailure(res, {
        action: "visit_assignment", target: { type: "patient", id: req.params.id }, metadata: { source: "ui", status: err.status ?? 500 },
      });
      if (!recorded) return unavailable(res);
      failVeterinarianRequest(res, err);
    }
  });

  // Human re-weighing bypasses the agent and approval gate, like assignment.
  post("/patients/:id/confirm-weight", [], async (req, res) => {
    res.set("Cache-Control", "no-store");
    const actor = actorFor(res);
    if (res.locals.machineClient || (identity.clinicId && actor.type !== "staff")) {
      if (!await recordDenial(eventFor(res, { action: "patient.weight_confirmed", outcome: "denied",
        target: { type: "patient", id: req.params.id }, metadata: { source: "ui", reason: "permission_denied", status: 403 } }))) return unavailable(res);
      return res.status(403).json({ error: "Weight confirmation requires clinic staff" });
    }
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 ||
          typeof body.weightKg !== "number" || !Number.isFinite(body.weightKg) || body.weightKg <= 0) {
        return rejectRequest(res, 400, { error: "Submit only the positive current weightKg" }, "invalid");
      }
      const { record } = await dataStore.confirmPatientWeight({ patientId: req.params.id, weightKg: body.weightKg },
        { source: "ui", actor, requestId: res.locals.requestId });
      return res.json({ weightKg: record.weightKg, weightRecordedAt: record.weightRecordedAt });
    } catch (err) {
      if (!await recordFailure(res, { action: "patient.weight_confirmed", target: { type: "patient", id: req.params.id },
        metadata: { source: "ui", status: err.status ?? 500 } })) return unavailable(res);
      return failVeterinarianRequest(res, err);
    }
  });

  // --- #196 CLN-01: the original prescriber voids or amends a saved prescription (lib/prescriptionCorrections.js). ---
  // A staff action, like re-weighing: it bypasses the agent and the approval queue because the prescriber's own submission
  // is the sign-off. The store re-checks the target, the roster and the sign-off inside its commit transaction and records
  // the success event there; HTTP records only refusals and failures (closed reasons, never the free-text reason).
  post("/visits/:id/prescriptions/:index/correction", [], async (req, res) => {
    res.set("Cache-Control", "no-store");
    const actor = actorFor(res);
    const target = { type: "visit", id: req.params.id };
    const refuse = async (status, reason, body) => {
      const recorded = status === 403 || status === 404
        ? await recordDenial(eventFor(res, { action: CORRECTION_HTTP_ACTION, outcome: "denied", target, metadata: { source: "ui", reason, status } }))
        : await recordFailure(res, { action: CORRECTION_HTTP_ACTION, target, metadata: { source: "ui", reason, status } });
      if (!recorded) return unavailable(res);
      return res.status(status).json(body);
    };
    if (res.locals.machineClient || (identity.clinicId && actor?.type !== "staff")) {
      return refuse(403, "permission_denied", { error: "Only the original prescriber can void or amend a prescription" });
    }
    const index = /^(0|[1-9][0-9]{0,3})$/.test(req.params.index) ? Number(req.params.index) : null;
    if (index === null || typeof dataStore.correctPrescription !== "function") return refuse(404, "not_found", { error: "No prescription at that position on this visit" });
    let request;
    try { request = parseCorrectionRequest(req.body); } catch (error) { return rejectRequest(res, 400, { error: error.message }, "invalid"); }
    try {
      const { replacement, ...fields } = request;
      const { record, replayed } = await dataStore.correctPrescription({ visitId: req.params.id, index, ...fields, ...(replacement ? { replacement } : {}) },
        { source: "ui", actor, requestId: res.locals.requestId }, { env });
      const correction = (record.prescriptionCorrections ?? []).findLast((c) => c.index === index) ?? null;
      return res.json({ visitId: record.id, correction, prescriptions: prescriptionStates(record), replayed: replayed === true });
    } catch (error) {
      if (error instanceof PrescriptionCorrectionError) {
        const reason = { 403: "permission_denied", 404: "not_found", 409: "conflict", 503: "error" }[error.status] ?? "invalid_request";
        if (error.status === 503) { await recordFailure(res, { action: CORRECTION_HTTP_ACTION, target, metadata: { source: "ui", reason, status: 503 } }); return unavailable(res); }
        return refuse(error.status, reason, { error: error.message, code: error.code });
      }
      if (error?.code === "PRESCRIPTION_RECORD_INCOMPLETE") return refuse(422, "invalid_request", { error: error.message });
      if (error?.code === "REQUEST_CONFLICT" || error?.status === 409) return refuse(409, "conflict", { error: "This submission was already used for a different correction; reload the visit" });
      if (error?.status === 400 && error?.expose) return refuse(400, "invalid_request", { error: error.message });
      logError(`prescription correction: failed (${reasonFor(error)})`);
      await recordFailure(res, { action: CORRECTION_HTTP_ACTION, target, metadata: { source: "ui", reason: "error", status: 500 } });
      return internalError(res);
    }
  });

  // --- Ask Rx: deterministic, veterinarian-initiated consultations ---

  // #45 UI routes (coordinator-approved context/proposal scope extension).
  get("/catalog-flags", ["chat"], async (req, res) => {
    const actor = actorFor(res);
    if (res.locals.machineClient || (req.query.mine !== "1" && !canConsultRx(actor, { clinicId: identity.clinicId }))) {
      return rejectRequest(res, 403, { error: "Catalog flags are available to clinic staff; clinic-wide access requires a veterinarian" }, "permission_denied");
    }
    if (Object.keys(req.query).some(key => !["mine", "offset"].includes(key)) || (req.query.mine !== undefined && req.query.mine !== "1")) {
      return rejectRequest(res, 400, { error: "Invalid catalog flag filter" }, "invalid");
    }
    let rows;
    const actorId = actor.id ?? (actor.type === "anonymous" ? "local-user" : undefined);
    if (req.query.mine === "1") {
      const vet = actor.type === "staff" ? (await veterinarians.list()).find(vet => vet.staffId === actor.id) : null;
      rows = vet ? await dataStore.listCatalogFlags({ prescribedBy: vet.name, actorId }) : [];
    } else rows = await dataStore.listCatalogFlags({ actorId });
    // Already-checked startups skip detection inputs; load the public diff lazily for display.
    if (flagsDiff === undefined) {
      try { flagsDiff = readCatalogFlagsDiff(); }
      catch { flagsDiff = null; }
    }
    // Expose the exact changed fields for the running version's inline diff entry.
    rows = rows.map(flag => ({ ...flag, ...(flagsDiff?.catalogVersion === flag.catalogVersion ? {
      diffEntry: { cfr: flag.cfr, change: flag.change,
        fields: (flagsDiff.changed ?? []).find(entry => entry.cfr === flag.cfr)?.fields ?? {} },
    } : {}) }));
    return sendPage(req, res, rows, { action: "catalog_flags_read", target: { type: "catalog_flag" },
      metadata: req.query.mine === "1" ? { filter: ["mine"] } : {} });
  });

  post("/catalog-flags/:id/acknowledge", ["chat"], async (req, res) => {
    const actor = actorFor(res);
    if (res.locals.machineClient || !canConsultRx(actor, { clinicId: identity.clinicId })) {
      return rejectRequest(res, 403, { error: NOT_A_VETERINARIAN }, "permission_denied");
    }
    const ack = await dataStore.acknowledgeCatalogFlag(req.params.id, { actor, requestId: res.locals.requestId });
    return res.json({ ...ack, acknowledged: true });
  });

  get("/rx/status", [], async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const catalog = currentCatalog();
      return res.json({ enabled: (await rxUiStatus()).enabled === true, catalog,
        ...(catalog.blocked ? { error: CATALOG_EXPIRED, asOf: catalog.asOf } : {}) });
    }
    catch { return unavailable(res); }
  });
  const rxVeterinarian = (action) => async (req, res, next) => {
    if (!res.locals.machineClient && canConsultRx(actorFor(res), { clinicId: identity.clinicId })) return next();
    if (!await recordDenial(eventFor(res, { action, outcome: "denied", target: { type: "visit", id: req.params.id },
      metadata: { source: "ui", reason: "permission_denied", status: 403 } }))) return unavailable(res);
    return res.set("Cache-Control", "no-store").status(403).json({ error: NOT_A_VETERINARIAN });
  };
  const rxRecord = async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      const visit = (await dataStore.listVisits()).find((v) => v.id === req.params.id);
      const patient = visit && await dataStore.findPatient({ id: visit.patientId });
      if (!visit || !patient) return rejectRequest(res, 404, { error: "Visit or patient not found" }, "not_found");
      res.locals.rxVisit = visit;
      res.locals.rxPatient = patient;
      return next();
    } catch {
      await recordFailure(res, { action: "rx_context_read", metadata: { source: "ui", reason: "error" } });
      return unavailable(res);
    }
  };
  get("/visits/:id/rx-context", [], rxVeterinarian("rx_context_read"), rxRecord, async (_req, res) => {
    const { rxPatient: patient, rxVisit: visit } = res.locals;
    if (!await disclose(res, { action: "rx_context_read", target: { type: "visit", id: visit.id },
      rows: [visit, patient], metadata: { source: "ui", fields: ["species", "breed", "weightKg", "weightRecordedAt", "currentMedications", "supplements", "pregnancyLactation", "environment"] } })) return unavailable(res);
    return res.json({ ...clinicalContext(patient, visit), weightMaxAgeDays: RX_WEIGHT_MAX_AGE_DAYS });
  });
  post("/visits/:id/rx-proposals", [], activeSession, rxVeterinarian("rx_proposal"), rxRecord, async (req, res) => {
    const parsed = rxProposalSchema.safeParse(req.body);
    if (!parsed.success) return rejectRequest(res, 400, { error: "Complete the required prescription fields or patient corrections" }, "invalid");
    const body = parsed.data;
    const { rxVisit: visit, rxPatient: patient } = res.locals;
    if (body.kind === "medication") {
      const section = rxCatalogFor().get(body.medication.fdaReference);
      const patientSpecies = canonicalSpecies(patient.species).species;
      if (!section || section.status === "withdrawn" || section.name !== body.medication.name || section.route !== body.medication.route ||
        !patientSpecies || !section.species.some((species) => canonicalSpecies(species).species === patientSpecies)) {
        return rejectRequest(res, 400, { error: "Drug, species and label route must match the approved catalog" }, "invalid");
      }
      // #50 is unchanged: the Rx recommendation path never prescribes a scheduled drug. #51 opens only manual recording.
      const schedule = defaultScheduleOf(body.medication);
      if (schedule) {
        return rejectRequest(res, 400, { error: `Controlled substance (C-${schedule}): not prescribed from Rx recommendations. Record it manually for prescriber approval.` }, "invalid");
      }
      const problem = await dataStore.prescriptionProblem?.({ id: visit.id, medications: [body.medication] });
      if (problem) return rejectRequest(res, 400, { error: problem }, "invalid");
    }
    if (body.kind === "patient") {
      const problem = await dataStore.patientProblem?.({ id: patient.id, ...body.fields });
      if (problem) return rejectRequest(res, 400, { error: problem }, "invalid");
    }
    const event = await record(eventFor(res, { action: "rx_proposal", outcome: "success", target: { type: "visit", id: visit.id }, metadata: { source: "ui" } }));
    if (!event) return unavailable(res);
    const run = await startTurnRun(res, "ui", event);
    if (!run) return unavailable(res);
    const tool = body.kind === "patient" ? "upsert_patient" : "upsert_visit";
    const params = body.kind === "patient" ? { id: patient.id, ...body.fields } : { id: visit.id, medications: [body.medication] };
    try {
      const pendingId = await new Promise((resolve, reject) => {
        // This promise stays alive until the normal approval screen settles it; always catch it.
        const completion = approvals.propose(body.sessionId, tool, params, "ui", actorFor(res), {
          run, onRecorded: ({ id }) => resolve(id),
        });
        completion.then(async (outcome) => {
          if (!outcome.approved) reject(new Error("Proposal was not queued"));
          if (outcome.released) return; // shutdown: the proposal and its run stay open for staff
          await turnWorkflow.endRun(run, { outcome: outcome.approved ? "success" : "denied" });
        }).catch(async () => {
          reject(new Error("Proposal could not be recorded"));
          await turnWorkflow.endRun(run, { outcome: "failure", reason: "error" }).catch(() => {});
        });
      });
      return res.status(202).json({ pendingId });
    } catch { return unavailable(res); }
  });
  // End #45 UI routes.

  // Ask Rx is a staff action: only code chooses the patient and routes to the Rx agent.
  const rxHourlyLimit = Number(env.RX_CONSULT_PER_HOUR ?? 10);
  if (!Number.isSafeInteger(rxHourlyLimit) || rxHourlyLimit < 1) throw new Error("RX_CONSULT_PER_HOUR must be a positive integer");
  const rxLimit = recordedLimit(createRateLimiter({ limit: rxHourlyLimit, windowMs: 60 * 60 * 1000, state, scope: "rx" }));
  post("/visits/:id/rx-consultations", ["chat"], activeSession, async (req, res, next) => {
    const actor = actorFor(res);
    if (res.locals.machineClient || !canConsultRx(actor, { clinicId: identity.clinicId })) {
      const denied = await recordDenial(eventFor(res, {
        action: "rx_consultation", outcome: "denied", target: { type: "visit", id: req.params.id },
        metadata: { source: "ui", reason: "permission_denied", status: 403 },
      }));
      if (!denied) return unavailable(res);
      return res.set("Cache-Control", "no-store").status(403).json({ error: NOT_A_VETERINARIAN });
    }
    const question = req.body?.question;
    if (typeof question !== "string" || !question.trim() || question.length > 4000) {
      return rejectRequest(res, 400, { error: "question must be 1–4000 characters" }, "invalid");
    }
    if (!rxAgent || !(await gate.status()).enabled) return rejectRequest(res, 409, { error: "Prescription recommendations are switched off" }, "permission_denied");
    const catalog = currentCatalog();
    if (catalog.blocked) return rejectRequest(res, 409, { error: CATALOG_EXPIRED, asOf: catalog.asOf }, "permission_denied");
    res.locals.rxCatalogAge = catalog;
    let visit;
    let patient;
    try {
      visit = (await dataStore.listVisits()).find((item) => item.id === req.params.id);
      patient = visit && await dataStore.findPatient({ id: visit.patientId });
    } catch {
      await recordFailure(res, { action: "rx_consultation", metadata: { source: "ui", reason: "error" } });
      return unavailable(res);
    }
    if (!visit || !patient) return rejectRequest(res, 404, { error: "Visit or patient not found" }, "not_found");
    // #74: a deceased patient is refused before any audit of a turn, A2A message or model call.
    if (isDeceased(patient)) {
      const denied = await recordDenial(eventFor(res, {
        action: "rx_consultation", outcome: "denied", target: { type: "visit", id: req.params.id },
        metadata: { source: "ui", reason: "patient_deceased", status: 409 },
      }));
      if (!denied) return unavailable(res);
      return res.set("Cache-Control", "no-store").status(409).json(deceasedBody());
    }
    res.locals.rxVisit = visit;
    res.locals.rxPatient = patient;
    // Reuse the recorded limiter with a server-derived veterinarian key; local mode uses the IP.
    return rxLimit({ ip: actor.id ?? req.ip }, res, () => next());
  }, async (req, res) => {
    const turnEvent = await record(eventFor(res, {
      action: "rx_consultation", outcome: "success", target: { type: "visit", id: req.params.id },
      metadata: { source: "ui", messageChars: req.body.question.length },
    }));
    if (!turnEvent) return unavailable(res);
    const run = await startTurnRun(res, "ui", turnEvent);
    if (!run) return unavailable(res);
    audit.screenText({ text: req.body.question, sessionId: req.body.sessionId, ip: req.ip, source: "ui", actor: res.locals.actor });
    let result;
    try {
      const visit = res.locals.rxVisit;
      const question = redactModelText(req.body.question, { staffNames: await modelStaffNames() });
      result = await rxAgent.consult({ patientId: visit.patientId, visitId: visit.id, question, initiator: actorFor(res), run, catalogStatus: res.locals.rxCatalogAge });
    } catch {
      result = { ok: false, code: "agent_failed" };
    }
    try {
      await turnWorkflow.endRun(run, { outcome: result.ok ? "success" : result.denied || result.code === "not_veterinarian" || result.code === "patient_deceased" ? "denied" : "failure",
        ...(result.ok ? {} : { reason: result.code === "patient_deceased" ? "patient_deceased" : result.denied || result.code === "not_veterinarian" ? "permission_denied" : result.code === "provider_unavailable" ? "provider_unavailable"
          // #73: deterministic refusals keep their own closed reason; they are not agent failures.
          : ["species_missing", "not_found", "invalid_species"].includes(result.code) ? result.code : "agent_error" }) });
    } catch {
      return unavailable(res);
    }
    res.set("Cache-Control", "no-store");
    if (result.ok) return res.json({ conversationId: result.conversationId,
      recommendation: attachDoses(result.recommendation, { catalog: rxCatalogFor(), patient: res.locals.rxPatient }), answer: withCatalogWarning(result.answer, res.locals.rxCatalogAge), catalog: catalogResponse(res.locals.rxCatalogAge) });
    if (result.code === "provider_unavailable") { // #185 HA-09 (K3)
      if (!await recordOutage(res, "ui", { type: "visit", id: req.params.id })) return unavailable(res);
      return res.status(503).json({ catalog: catalogResponse(res.locals.rxCatalogAge), error: PROVIDER_UNAVAILABLE_MESSAGE, code: PROVIDER_UNAVAILABLE });
    }
    const status = result.denied || result.code === "not_veterinarian" ? 403
      : result.code === "disabled" || result.code === "patient_deceased" ? 409 : result.code === "not_found" ? 404
      : result.code === "log_unavailable" || result.message === LOG_UNAVAILABLE ? 503
      : (result.code === "unverifiable" || result.code === "invalid_species" || result.code === "species_missing") ? 422 : 502;
    const recorded = await record(eventFor(res, {
      action: "rx_consultation_result", outcome: status === 403 || result.code === "patient_deceased" ? "denied" : "failure",
      target: { type: "visit", id: req.params.id }, runId: run.runId,
      metadata: { source: "ui", status, ...(result.code === "patient_deceased" ? { reason: "patient_deceased" } : {}) },
    }));
    if (!recorded) return unavailable(res);
    if (result.code === "patient_deceased") return res.status(409).json({ catalog: catalogResponse(res.locals.rxCatalogAge), ...deceasedBody() });
    // #73: the patient-record refusals carry a code so Ask Rx shows the server's own text, not the generic status text.
    const patientRefusal = new Map([["not_found", [RX_PATIENT_NOT_FOUND, "PATIENT_NOT_FOUND"]], ["species_missing", [SPECIES_MISSING, "SPECIES_MISSING"]],
      ["invalid_species", [INVALID_SPECIES, "INVALID_SPECIES"]]]).get(result.code);
    if (patientRefusal) return res.status(status).json({ catalog: catalogResponse(res.locals.rxCatalogAge), error: patientRefusal[0], code: patientRefusal[1] });
    return res.status(status).json({ catalog: catalogResponse(res.locals.rxCatalogAge), error: status === 409 ? "Prescription recommendations are switched off"
      : status === 403 ? NOT_A_VETERINARIAN : status === 503 ? LOG_UNAVAILABLE : status === 422 ? RX_UNVERIFIABLE : RX_FAILED });
  });

  // --- Chat: streams NDJSON events from the pi agent session ---

  post("/chat", ["chat"], chatLimiter, activeSession, async (req, res) => {
    const { message, sessionId } = req.body;

    if (typeof message !== "string" || !message.trim()) {
      return rejectRequest(res, 400, { error: "message is required" }, "invalid");
    }
    if (message.length > limits.maxMessageChars) {
      return rejectRequest(res, 413, { error: `message is too long (limit ${limits.maxMessageChars} characters)` }, "invalid_request");
    }

    // #180 HA-04: the session's turn lease comes first; nothing about the turn is written without it.
    const turn = await takeTurn(res, "chat", sessionId);
    if (!turn) return;
    const stats = { toolCalls: 0, tools: new Set() };
    let outcome = "done";
    try {
    const recovery = await recoveryFor(res, turn, "chat", sessionId);
    if (recovery === false) return unavailable(res);
    // The agent turn can disclose clinic data in streamed text, so its intent is durable before any byte.
    const turnEvent = await record(eventFor(res, {
      action: "agent_turn", outcome: "success", target: { type: "agent_session" }, metadata: { source: "chat", messageChars: message.length },
    }));
    if (!turnEvent) return unavailable(res);
    const run = await startTurnRun(res, "chat", turnEvent);
    if (!run) return unavailable(res);
    bindTurnFence(run, turn.handle); // proposals of this turn commit only while it holds the lease
    await beginTranscript(turn, "chat", sessionId, { kind: "staff", chars: message.length });

    const send = openStream(res, sessionId);
    const audited = { sessionId, ip: req.ip, source: "chat", actor: res.locals.actor };
    audit.screenText({ text: message, ...audited });
    const safeMessage = redactModelText(message, { staffNames: await modelStaffNames() });

    try {
      await runTurn(run, async () => {
        const session = await getSession(sessionId, "chat", res.locals.actor, run);
        turn.session = session;
        send({ type: "session", sessionId });
        if (recovery) send({ type: "notice", code: SESSION_RECOVERED, message: RECOVERY_NOTICE });
        return session;
      }, recovery ? `${recovery}\n\nStaff message:\n${safeMessage}` : safeMessage, send, audited, stats);
      send({ type: "done" });
    } catch (err) {
      outcome = "error";
      send(await turnError(err, res, "chat"));
    } finally {
      await endTranscript(turn, "chat", sessionId, { outcome, tools: stats.tools });
      await turn.release();
      res.end();
    }
    } finally { await turn.release(); }
  });

  // --- Approval gate: changes the agent proposes wait here until staff decide ---

  const integrationProposals = createIntegrationProposals({ approvals, sessions, workflow: turnWorkflow, state });
  const machineOnly = async (_req, res, next) => {
    if (res.locals.machineClient) return next();
    return rejectRequest(res, 403, { error: "Machine credential required" }, "permission_denied");
  };
  post("/integrations/proposals", ["propose"], machineOnly, chatLimiter, async (req, res) => {
    let body;
    try { body = parseIntegrationProposal(req.body); }
    catch { return rejectRequest(res, 400, { error: "Invalid proposal tool or parameters" }, "invalid_request"); }
    // Same prescription preflight as the clinic agent's upsert_visit tool: never queue a change the save refuses.
    if (body.tool === "upsert_visit" && (body.params.medications?.length || body.params.patientId != null)) {
      let problem;
      try { problem = await dataStore.prescriptionProblem?.(body.params); }
      catch { return unavailable(res); }
      if (problem) return rejectRequest(res, 400, { error: problem }, "invalid");
    }
    if (body.tool === "upsert_patient" && body.params.id && Object.hasOwn(body.params, "species")) {
      let problem;
      try { problem = await dataStore.patientProblem?.(body.params); }
      catch { return unavailable(res); }
      if (problem) return rejectRequest(res, 400, { error: problem }, "invalid");
    }
    try {
      const queued = await integrationProposals.propose({ ...body, clientId: res.locals.machineClient.id, actor: actorFor(res) });
      return res.status(202).json(queued);
    } catch (error) {
      if (error.status === 429) return rejectRequest(res, 429, { error: "Proposal capacity reached" }, "rate_limited");
      return unavailable(res);
    }
  });
  get("/integrations/proposals/:id", ["propose"], machineOnly, async (req, res) => {
    let outcome;
    try { outcome = await integrationProposals.get(req.params.id, res.locals.machineClient.id); }
    catch { return unavailable(res); }
    if (!outcome) return rejectRequest(res, 404, { error: "Proposal not found" }, "not_found");
    if (!await disclose(res, { action: "integration_proposal_read", target: { type: "approval_action", id: req.params.id },
      rows: outcome.record ? [outcome.record] : [] })) return unavailable(res);
    return res.json(outcome);
  });

  // Proposals that belong to no staff browser: MCP clients and event-triggered agents. Any signed-in staff member may review them.
  const isShared = async (id) => isAgentSession(id) || await sessions.isMachine(id);

  get("/actions", [], knownSession, async (req, res) => {
    const actions = await Promise.all((await approvals.listForStaff(req.query.sessionId, isShared)).map(async (action) => ({
      ...action, ...await approvals.prescriberStatus?.(action.id, actorFor(res)),
    })));
    res.set("Cache-Control", "no-store");
    return sendPage(req, res, actions, { action: "approval_queue_read", target: { type: "approval_action" } });
  });

  for (const decision of ["approve", "reject"]) {
    post(`/actions/:id/${decision}`, [], knownSession, async (req, res) => {
      // #190: in production only a verified staff session decides a proposal (the gate refuses anything else too).
      if (mode === "production" && res.locals.actor?.type !== "staff") {
        if (!await recordDenial(eventFor(res, { action: `approval_${decision}`, target: { type: "approval_action", id: req.params.id }, outcome: "denied",
          metadata: { decision, reason: "permission_denied", status: 403 } }))) return unavailable(res);
        return res.status(403).json({ error: "Approval needs a signed-in staff member" });
      }
      const { sessionId } = req.body;
      const notFound = () => res.status(404).json({ error: "No pending action found for this session (it may have expired)" });
      const proposalSession = await approvals.sessionForStaff(req.params.id, sessionId, isShared);
      if (!proposalSession) return notFound();
      // #17: the decision joins the proposal's workflow run (trusted, from the gate, never from the request).
      const runId = (await approvals.describe?.(req.params.id))?.runId;
      const review = {
        action: `approval_${decision}`, target: { type: "approval_action", id: req.params.id }, ...(runId ? { runId } : {}), metadata: { decision },
      };
      if (decision === "approve") {
        const permission = await approvals.prescriberStatus?.(req.params.id, actorFor(res));
        if (permission?.canApprove === false && !permission.canCompleteLocally) {
          if (!await recordDenial(eventFor(res, { ...review, outcome: "denied", metadata: { decision, reason: "permission_denied", status: 403 } }))) return unavailable(res);
          return res.status(403).json({ error: permission.approvalMessage });
        }
      }
      // The staff decision is durable before it takes effect; an approved change's own
      // success event is written by the store transaction with the reviewer attached.
      const decided = await record(eventFor(res, { ...review, outcome: "success" }));
      if (!decided) return unavailable(res);
      // A decision that cannot be carried out is its own durable outcome (approval_apply), caused by
      // the decision event. Reusing the decision's action under the same request ID would be refused
      // by the store's (requestId, action) idempotency and leave only the "success" decision behind.
      const applyFailed = (reason) => recordFailure(res, {
        action: "approval_apply", target: review.target, causationId: decided.eventId, metadata: { decision, reason },
      });
      let found;
      try {
        // The decision event causes the terminal outcome and any committed change.
        found = await approvals[decision](proposalSession, req.params.id, res.locals.actor, {
          requestId: res.locals.requestId, causationId: decided.eventId,
          ...(decision === "approve" && Object.hasOwn(req.body, "localFields") ? { localFields: req.body.localFields } : {}),
        });
        if (found) await approvals.whenSettled?.(req.params.id);
      } catch (error) {
        if (error?.code === "LOCAL_FIELDS_INVALID") {
          await applyFailed("invalid_request");
          return res.status(422).json({ error: error.message, code: error.code });
        }
        if (error?.code === "PRESCRIBER_REQUIRED" || error?.code === "STAFF_REQUIRED") {
          if (!await recordDenial(eventFor(res, { action: "approval_apply", target: review.target, outcome: "denied",
            causationId: decided.eventId, metadata: { decision, reason: "permission_denied", status: 403 } }))) return unavailable(res);
          return res.status(403).json({ error: error.message, code: error.code });
        }
        // The record changed after the proposal so the prescription can no longer be completed: say why.
        if (error?.code === "PRESCRIPTION_RECORD_INCOMPLETE") {
          await applyFailed("invalid_request");
          return res.status(422).json({ error: error.message });
        }
        // #34: the record changed after the proposal, so nothing was saved; staff must review the current record.
        if (error?.code === "PROPOSAL_CONFLICT") {
          await applyFailed("conflict");
          return res.status(409).json({ error: error.message, code: "conflict" });
        }
        await applyFailed("error");
        return internalError(res);
      }
      if (!found) {
        await applyFailed("not_found");
        return notFound();
      }
      if (decision === "reject") audit.approvalRejected({ sessionId: proposalSession, ip: req.ip, actionId: req.params.id, actor: res.locals.actor });
      return res.json({ status: decision === "approve" ? "approved" : "rejected" });
    });
  }

  // --- Upload: structured CSV/JSON is validated and previewed, then written by code (no LLM) ---

  post("/upload", ["upload"], uploadLimiter, activeSession, async (req, res) => {
    const { content, sessionId } = req.body;
    const filename = sanitizeFilename(req.body.filename);

    if (typeof content !== "string" || !content.trim()) {
      return rejectRequest(res, 400, { error: "content is required" }, "invalid");
    }

    let upload;
    try {
      upload = parseUpload(filename, content);
    } catch (err) {
      return rejectRequest(res, 400, { error: `Could not parse ${filename || "file"}: ${err.message}` }, "invalid");
    }

    if (upload.records?.length === 0) {
      return rejectRequest(res, 400, { error: "No records found in file" }, "invalid");
    }

    // Structured previews name existing patients they match; free text starts an agent turn.
    // Either way the disclosure is durable before the stream opens.
    let plan;
    if (upload.records) {
      try {
        plan = await planIntake(dataStore, upload.records);
      } catch {
        return internalError(res);
      }
      const matched = matchedPatientIds(plan);
      if (matched.length > MAX_SCOPE_IDS) {
        return rejectRequest(res, 413, { error: `An upload may update at most ${MAX_SCOPE_IDS} existing patients` }, "invalid_request");
      }
      const preview = previewIntake(plan);
      const committed = await disclose(res, {
        action: "intake_preview", target: { type: "patient" }, rows: matched, idOf: (id) => id,
        metadata: {
          source: "intake", format: /\.json$/i.test(filename) || /^[[{]/.test(content.trim()) ? "json" : "csv",
          recordCount: upload.records.length, createdCount: preview.created, updatedCount: preview.updated, rejectedCount: preview.rejected.length,
        },
      });
      if (!committed) return unavailable(res);
    }
    let intakeRun;
    // #180 HA-04: a text intake is an agent turn and takes the session's intake turn lease; a structured preview is not.
    const turn = plan ? { release: async () => {} } : await takeTurn(res, "intake", sessionId);
    if (!turn) return;
    const stats = { toolCalls: 0, tools: new Set() };
    let outcome = "done";
    let recovery = null;
    try {
    if (!plan) {
      recovery = await recoveryFor(res, turn, "intake", sessionId);
      if (recovery === false) return unavailable(res);
      const turnEvent = await record(eventFor(res, {
        action: "agent_turn", outcome: "success", target: { type: "agent_session" },
        metadata: { source: "intake", format: "text", contentChars: upload.text.length },
      }));
      if (!turnEvent) return unavailable(res);
      intakeRun = await startTurnRun(res, "intake", turnEvent);
      if (!intakeRun) return unavailable(res);
      bindTurnFence(intakeRun, turn.handle);
      await beginTranscript(turn, "intake", sessionId, { kind: "upload", chars: upload.text.length });
    }

    const send = openStream(res, sessionId);

    try {
      send({ type: "session", sessionId });
      if (plan) {
        const pendingId = plan.items.length ? await pendingIntakes.add(sessionId, plan) : null;
        send({ type: "parsed", count: upload.records.length });
        send({ type: "preview", pendingId, ...previewIntake(plan) });
      } else {
        const audited = { sessionId, ip: req.ip, source: "intake", actor: res.locals.actor };
        audit.screenText({ text: upload.text, ...audited });
        const prompt = buildTextIntakePrompt(upload.text, { staffNames: await modelStaffNames() });
        await runTurn(intakeRun, async () => {
          const session = await getSession(sessionId, "intake", res.locals.actor, intakeRun);
          turn.session = session;
          if (recovery) send({ type: "notice", code: SESSION_RECOVERED, message: RECOVERY_NOTICE });
          return session;
        }, recovery ? `${recovery}\n\nStaff message:\n${prompt}` : prompt, send, audited, stats);
      }
      send({ type: "done" });
    } catch (err) {
      outcome = "error";
      send(await turnError(err, res, "intake"));
    } finally {
      if (!plan) await endTranscript(turn, "intake", sessionId, { outcome, tools: stats.tools });
      await turn.release();
      res.end();
    }
    } finally { await turn.release(); }
  });

  const CONFIRM_FAILED = "The upload could not be saved. Nothing more was changed; check the patient list and try again.";
  post("/upload/confirm", ["upload"], knownSession, async (req, res) => {
    const { sessionId, pendingId } = req.body;
    // #88: the rows staff ticked as "I've checked these changes"; anything but an array of integers ticks nothing.
    const checkedRows = Array.isArray(req.body.checkedRows) ? req.body.checkedRows.filter(Number.isInteger) : [];
    let plan;
    try { plan = typeof pendingId === "string" ? await pendingIntakes.take(sessionId, pendingId) : null; }
    catch { return unavailable(res); }

    if (!plan) {
      return rejectRequest(res, 404, { error: "No pending intake found for this session (it may have expired)" }, "not_found");
    }

    const send = openStream(res, sessionId);

    try {
      send({ type: "session", sessionId });
      send({ type: "summary", ...(await commitIntake(dataStore, plan, { source: "upload-confirm", sessionId, actor: res.locals.actor, requestId: res.locals.requestId }, { checkedRows })) });
      send({ type: "done" });
    } catch (err) {
      send({ type: "error", message: publicMessage(err, CONFIRM_FAILED, {
        context: "upload confirm", correlationId: res.locals.requestId, log: logError,
      }) });
    } finally {
      res.end();
    }
  });

  // --- Tenant audit history and export (#19): admin or explicit audit scopes, self-audited before bytes ---
  registerAuditHistoryRoutes({ get, dataStore, record, recordDenial, eventFor, rejectRequest, unavailable });

  // --- #51 MA-09: controlled-substance log export. Clinic admin only (the audit-export staff check, never a machine
  // client); the export event (filter names, row count) commits before any byte is sent. ---
  get("/controlled-substances/export", [], async (req, res) => {
    res.set("Cache-Control", "no-store");
    const target = { type: "controlled_substance_log" };
    const actor = res.locals.actor;
    if (res.locals.machineClient || actor?.type !== "staff" || !auditPermission({ actor, machineClient: res.locals.machineClient }, "export")) {
      await recordDenial(eventFor(res, { action: CONTROLLED_EXPORT_ACTION, outcome: "denied", target, metadata: { reason: "permission_denied", status: 403 } }));
      return res.status(403).json({ error: "Clinic administrator permission required" });
    }
    let query;
    try { query = parseControlledExportQuery(req.query); } catch (error) { return rejectRequest(res, 400, { error: error.message }, "invalid"); }
    let rows;
    try {
      if (typeof dataStore.listControlledSubstanceLog !== "function") return unavailable(res);
      rows = await dataStore.listControlledSubstanceLog(query);
    } catch {
      await recordFailure(res, { action: CONTROLLED_EXPORT_ACTION, target, metadata: { reason: "error" } });
      return unavailable(res);
    }
    if (rows.length > MAX_EXPORT_ROWS) {
      return rejectRequest(res, 413, { error: `An export may contain at most ${MAX_EXPORT_ROWS} rows; narrow the date range or drug` }, "invalid_request");
    }
    // #196: each returned original's current state, from a bounded lookup of its own correction ids (also corrections made
    // after the range). Without it the report would show a voided entry as current, so it fails closed.
    let status;
    try { status = typeof dataStore.controlledSubstanceStatus === "function" ? await dataStore.controlledSubstanceStatus(rows) : new Map(); }
    catch {
      await recordFailure(res, { action: CONTROLLED_EXPORT_ACTION, target, metadata: { reason: "error" } });
      return unavailable(res);
    }
    const filter = Object.entries(query).filter(([, value]) => value !== undefined).map(([name]) => name);
    const committed = await record(eventFor(res, {
      action: CONTROLLED_EXPORT_ACTION, outcome: "success", target,
      scope: { recordIds: rows.slice(0, MAX_SCOPE_IDS).map((row) => row.entry_id), count: rows.length, truncated: rows.length > MAX_SCOPE_IDS },
      metadata: { format: "csv", filter, returnedCount: rows.length },
    }));
    if (!committed) return unavailable(res);
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="controlled-substances-${actor.clinicId}-${query.from}-${query.to}.csv"`,
      "X-Content-Type-Options": "nosniff",
    });
    return res.send(controlledLogCsv(rows, { status }));
  });

  // #186 OBS-01: the staff path of the scrape (the machine path is registered before the API middleware, above). A
  // staff administrator passes; any other actor is refused and the refusal is audited. This path keeps the full API
  // chain (clinic binding, readiness, OIDC), so staff access stays fail closed during a storage outage.
  if (metricsOn) {
    const metricsOperator = async (_req, res, next) => {
      const actor = actorFor(res);
      if (res.locals.machineClient?.permissions?.has(METRICS_SCOPE)) return next();
      if (actor?.type === "staff" && actor.role === "admin") return next();
      await httpAudit.record(eventFor(res, { action: "metrics.read", outcome: "denied", target: { type: "feature", id: "metrics" } })).catch(() => null);
      return res.set("Cache-Control", "no-store").status(403).json({ error: "Administrator or metrics credential required" });
    };
    get("/metrics", [METRICS_SCOPE], metricsOperator, scrapeMetrics);
  }

  // Unknown API routes are refused (and recorded) rather than falling through to static files.
  api.use((_req, res) => rejectRequest(res, 404, { error: "Not found" }, "not_found"));

  app.use(async (err, req, res, _next) => {
    if (res.headersSent) {
      // Express's default handler writes the exception stack to stderr before closing an open response.
      logHiddenError(err, { context: "response stream failed", correlationId: res.locals.requestId, log: logError });
      return res.destroy();
    }
    const status = err.status ?? 500;
    const body = { error: err.expose ? err.message : "Internal server error" };
    // Body parsing refusals (malformed JSON, oversized bodies) on the API are recorded denials.
    if (status >= 400 && status < 500 && req.originalUrl.startsWith("/api/")) {
      return rejectRequest(res, status, body, status === 413 ? "invalid_request" : "invalid");
    }
    res.status(status).json(body);
  });

  // #17 background hooks (start()) verify the clinic binding through the same guard before writing evidence.
  app.locals.ensureClinicBinding = ensureClinicBinding;
  app.locals.ensureCatalogFlags = ensureCatalogFlags;
  app.locals.releaseLocalTurns = async () => {
    closingTurns = true;
    await Promise.all([...localTurns].map(async (turn) => {
      try { turn.session?.abort?.(); } catch { /* already finished */ }
      await turn.release();
    }));
  };
  // Startup recovery must never close this app's own in-progress turn runs or pending proposals: the
  // listener accepts requests while recovery is still running.
  app.locals.isWorkflowLive = ({ runId, proposalId } = {}) =>
    Boolean((runId && turnWorkflow.isActiveRun(runId)) || (proposalId && approvals.isLocal?.(proposalId)));
  // #139: the expiry sweep in start() uses the same durable state.
  app.locals.durableState = state;
  app.locals.clock = clock;
  // #138: follow the database's active catalog version (an activation by another replica or the operator CLI). On a
  // change, catalog flags (#103) are processed for the new version; age (#102) and the readers follow automatically.
  // #179: start() follows the version on every replica with { processFlags: false } and processes the durable flags
  // once per interval for the clinic, under the "catalog-refresh" schedule lease.
  app.locals.refreshCatalog = async ({ processFlags = true } = {}) => {
    if (!isDatabaseCatalogRequired() || !dataStore?.authority) return activeCatalog();
    const before = activeCatalog();
    const after = await refreshActiveCatalog({ authority: dataStore.authority });
    if (after && after !== before) {
      flagsStartup = undefined;
      flagsDiff = catalogDiff;
      flagsDiagnosticLogged = false;
      if (processFlags) await ensureCatalogFlags().catch(() => logError("catalog flags: processing for the new catalog version unavailable"));
    }
    return after;
  };
  return app;
}

export function start({
  // #86: strict, range-checked (lib/envConfig.js); an invalid value stops startup before anything listens.
  snapshotIntervalMs = intSetting(process.env, "BACKUP_INTERVAL_MS"),
  shutdownTimeoutMs = intSetting(process.env, "SHUTDOWN_TIMEOUT_MS"),
  drainMs = intSetting(process.env, "VET_DRAIN_MS"),
  recoveryIntervalMs = intSetting(process.env, "VET_RECOVERY_INTERVAL_MS"),
} = {}) {
  // #190 K1: an explicit, fully configured mode before anything else; development says so loudly.
  if (assertOperatingMode(process.env, { storage: true }) === "development") logError(DEVELOPMENT_WARNING);
  const port = resolveListenPort();
  const host = resolveListenHost();
  assertSafeAgentSettings();
  const drain = createRequestDrain();
  const audit = createAudit(auditTrackerSettings(process.env)); // #249: strict VET_AUDIT_* settings stop startup
  const identity = createClinicIdentity(process.env);
  const systemActor = identity.system("backup");
  // #138 deploy step: the database roster (one-time import of the legacy file) and the reviewed catalog artefacts
  // loaded into the database, with the active database version installed. Catalog readers never fall back to files;
  // until this succeeds the API and /readyz answer 503, and it is retried on the recovery interval.
  requireDatabaseCatalog();
  const roster = createDatabaseRoster({ authority: () => store.authority, env: process.env });
  processRoster.use(roster);
  let app;
  let preparing;
  const ensureReferenceData = () => (preparing ??= (async () => {
    await app.locals.ensureClinicBinding();
    const reference = await prepareReferenceData({ store, roster, env: process.env, actor: identity.system("catalog") });
    log(`reference data: catalog ${reference.bundle.catalogVersion} active (load ${reference.load.status}, activation ${reference.activation.status}); roster ${reference.roster.status}`);
    app.locals.ensureCatalogFlags().catch(() => logError("catalog flags: startup processing unavailable"));
    return reference;
  })().catch((error) => { preparing = undefined; throw error; }));
  app = createApp({ env: { ...process.env, HOST: host, PORT: String(port) }, audit,
    isDraining: drain.isDraining, trackRequest: drain.track, referenceData: ensureReferenceData });
  ensureReferenceData().catch((error) => logHiddenError(error, { context: "reference data: not ready", log: logError }));
  // #17: background work is durable evidence under configured system principals (never stdout-only).
  const recordSystem = async (input) => {
    try {
      await app.locals.ensureClinicBinding();
      await store.appendAuditEvent(input);
    } catch (error) {
      logError(`audit: ${input.action} not recorded (${reasonFor(error)})`);
    }
  };
  // #179 HA-03: scheduled snapshots, expired-work sweeps and the catalog refresh check each run under their own
  // clinic-scoped schedule lease, once per interval across replicas (lib/scheduledWork.js); other replicas skip.
  const scheduler = createScheduler({ authority: store.authority, clinicId: identity.clinicId, diagnostics: logError,
    before: () => app.locals.ensureClinicBinding() });
  // claim: the scheduled tick's lease, fenced inside the snapshot's write; the shutdown snapshot has none.
  const snapshot = async (trigger = "scheduled", claim = null) => {
    try {
      const result = await store.snapshot(trigger, claim ? { fence: (t) => scheduler.fence(t, claim) } : undefined);
      audit.systemEvent({ action: "scheduled_backup", outcome: "success", actor: systemActor });
      await recordSystem({
        action: "system.snapshot", outcome: "success", actor: systemActor, target: { type: "snapshot", ...(result ? { id: result } : {}) },
        metadata: { source: "system", trigger, recordCount: result ? 1 : 0 },
      });
      return result;
    } catch (error) {
      if (isFenced(error)) throw error; // the interval belongs to another replica now: no snapshot and no evidence
      audit.systemEvent({ action: "scheduled_backup", outcome: "failure", actor: systemActor });
      await recordSystem({
        action: "system.snapshot", outcome: "failure", actor: systemActor, target: { type: "snapshot" },
        metadata: { source: "system", trigger, reason: "storage_unavailable" },
      });
      throw error;
    }
  };
  // Restart recovery: close runs/proposals and resolve delivery attempts a previous server process left open.
  const recoveryActor = identity.system("recovery");
  // #139: the same interval runs the one durable-state expiry sweep and the approval gate's expiry.
  const { durableState } = app.locals;
  // #179: the leased expired-work sweep. Each step arbitrates its own rows; the claim is checked before each step, so
  // a holder that stalled past its interval stops at the next boundary.
  const sweepExpired = async (claim) => {
    await app.locals.ensureClinicBinding();
    await scheduler.check(claim);
    await recoverExpiredRuns({ dataStore: store, actor: recoveryActor });
    await scheduler.check(claim);
    await createDeliveryOutbox({ dataStore: store, actor: identity.system("delivery"), transports: {} }).recoverUnknown({ actor: recoveryActor });
    await scheduler.check(claim);
    await durableState.sweep();
    await approvalGate.sweepExpired();
  };
  // #179: the leased catalog refresh check: the winner syncs this process's catalog pointer (no flags), then processes
  // the durable catalog flags for the database's active version (idempotent per version).
  const refreshCatalogFlags = catalogRefreshJob({ check: (claim) => scheduler.check(claim),
    syncPointer: () => app.locals.refreshCatalog({ processFlags: false }), processFlags: () => app.locals.ensureCatalogFlags() });
  // Per process on EVERY replica (never leased): the readiness bootstrap and this process's catalog view.
  // #138: retried until ready, then the database's active catalog version is followed.
  const followCatalog = async () => {
    try { await ensureReferenceData(); await app.locals.refreshCatalog({ processFlags: false }); }
    catch (error) { logError(`reference data: not ready (${reasonFor(error)})`); }
  };
  const sweepFailed = (error) => logError(`recovery: expired lease sweep failed (${reasonFor(error)})`);
  const recovered = (async () => {
    await app.locals.ensureClinicBinding();
    // Durable pending approvals (and their runs) are still open work: restart recovery never cancels them.
    const pending = await approvalGate.liveWork();
    await recoverInterruptedWorkflows({
      dataStore: store, actor: recoveryActor, sources: ["chat", "intake"], diagnostics: logError,
      isLive: (work) => app.locals.isWorkflowLive(work) || Boolean(work.runId && agentWorkflow.isActiveRun(work.runId))
        || pending.proposalIds.has(work.proposalId) || pending.runIds.has(work.runId),
    });
    // MA-15: a run interrupted by a crash is closed here; its job is taken over when the worker's lease runs out.
    const liveJobs = await defaultAgentJobs?.liveRunIds() ?? new Set();
    await recoverInterruptedWorkflows({ dataStore: store, actor: recoveryActor, sources: ["workflow"], diagnostics: logError,
      isLive: (work) => Boolean(work.runId && (agentWorkflow.isActiveRun(work.runId) || liveJobs.has(work.runId))) || pending.proposalIds.has(work.proposalId) });
    await scheduler.tick("expired-sweep", recoveryIntervalMs, sweepExpired).catch(sweepFailed);
    await followCatalog();
  })().catch((error) => logError(`recovery: interrupted workflow recovery failed (${reasonFor(error)})`));
  // Lease-based recovery repeats: runs of crashed/stalled MCP connections and delivery attempts are only
  // recoverable once their persisted leases expire, which may be after this server started.
  app.locals.clock.sample(); // #178 HA-02: database-to-host skew, sampled on start and on the recovery interval
  scheduler.every("expired-sweep", recoveryIntervalMs, sweepExpired, { onError: sweepFailed });
  scheduler.every("catalog-refresh", recoveryIntervalMs, refreshCatalogFlags,
    { onError: () => logError("catalog flags: scheduled refresh check unavailable") });
  setInterval(() => {
    followCatalog();
    app.locals.clock.sample();
  }, recoveryIntervalMs).unref();
  const agentWorker = defaultAgentJobs ? startAgentWorker(defaultAgentJobs, { before: ensureReferenceData, diagnostics: logError }) : null;
  const server = app.listen(port, host, () => {
    const address = server.address();
    const hostname = address.family === "IPv6" ? `[${address.address}]` : address.address;
    log(`Vet clinic agent front end running at http://${hostname}:${address.port}`);
    scheduler.every("scheduled-snapshot", snapshotIntervalMs, (claim) => snapshot("scheduled", claim),
      { onError: (error) => logHiddenError(error, { context: "backup: scheduled snapshot failed", log: logError }) });
  });
  server.once("error", (err) => {
    logHiddenError(err, { context: "Could not listen on configured HOST and PORT", log: logError });
    process.exitCode = 1;
  });
  let stopAgentWorker;
  let releaseApprovals;
  installShutdown(server, {
    // #139: pending proposals are NOT cancelled: they stay in the clinic authority for staff on any replica or after
    // the restart. Only this process's waiting agent turns are answered, so in-flight requests can finish.
    // #136: the store (and with PostgreSQL its pool) closes after in-flight requests and the final snapshot.
    snapshot: async () => {
      try {
        await app.locals.releaseLocalTurns();
        await releaseApprovals;
        await stopAgentWorker;
        await recovered;
        await scheduler.stop(); // #179: no scheduled tick runs (or is still running) once the shutdown snapshot starts
        return await snapshot("shutdown");
      } finally {
        await store.close().catch((error) => {
          logError(`shutdown: storage close failed (${reasonFor(error)})`);
          throw error;
        });
      }
    },
    timeoutMs: shutdownTimeoutMs,
    drain,
    drainMs,
    onDrain: () => {
      scheduler.stop().catch(() => {});
      stopAgentWorker = agentWorker?.stop();
      releaseApprovals = approvalGate.releaseLocal().catch(() => logError("shutdown: waiting agent turns not released"));
    },
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { start(); } catch (err) {
    if (err?.expose === true || err instanceof InvalidIntegerSetting) logError(err.message);
    else logHiddenError(err, { context: "server: startup failed", log: logError });
    process.exitCode = 1;
  }
}
