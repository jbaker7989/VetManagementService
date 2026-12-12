import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { approvalGate, getOrCreateSession, IDLE_TTL_MS, store } from "./lib/agentSession.js";
import { createAudit } from "./lib/audit.js";
import { assignVeterinarian } from "./lib/assignment.js";
import { findInstructionLike } from "./lib/injectionDetector.js";
import { buildTextIntakePrompt, commitIntake, MAX_UPLOAD_BYTES, parseUpload, planIntake, previewIntake, sanitizeFilename } from "./lib/intake.js";
import { summarizePatient } from "./lib/modelViews.js";
import { createStreamScrubber } from "./lib/outputFilter.js";
import { createPendingStore } from "./lib/pendingStore.js";
import { createRateLimiter } from "./lib/rateLimiter.js";
import { createRequestGuard } from "./lib/requestGuard.js";
import { log, logError } from "./lib/log.js";
import { createSessionRegistry } from "./lib/sessionRegistry.js";
import { installShutdown } from "./lib/shutdown.js";
import { assertSafeAgentSettings, resolveListenHost, resolveListenPort } from "./lib/startupChecks.js";
import { createVeterinarianRoster } from "./lib/veterinarians.js";
import { createClinicIdentity } from "./lib/clinicIdentity.js";
import { createStaffOidc } from "./lib/staffOidc.js";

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
  env = process.env,
  isDraining = () => false,
  pendingIntakes = createPendingStore(),
  approvals = approvalGate,
  sessions = createSessionRegistry({ idleMs: IDLE_TTL_MS }),
  audit = createAudit(),
  limits = DEFAULT_LIMITS,
  veterinarians = createVeterinarianRoster(),
  allowLoopbackOIDCForTests = false,
} = {}) {
  const app = express();
  const api = express.Router();
  const identity = createClinicIdentity(env);
  const { checkHost, checkApi, allowMachine } = createRequestGuard({
    env, audit, anonymousActor: () => identity.anonymous(), machineActor: (client) => identity.machine(client),
  });
  const staffOidc = createStaffOidc({ env, identity, audit, allowLoopbackOIDCForTests });
  if (identity.clinicId && !staffOidc) throw new Error("Clinic-scoped web deployments require verified staff OIDC authentication");
  const parseBody = express.json({ limit: MAX_UPLOAD_BYTES });
  const get = (route, permissions, ...handlers) => api.get(route, allowMachine(...permissions), ...handlers);
  const post = (route, permissions, ...handlers) => api.post(route, allowMachine(...permissions), parseBody, ...handlers);
  const owner = (res) => {
    if (res.locals.actor?.type === "staff") return `staff:${res.locals.actor.clinicId}:${res.locals.actor.id}`;
    return res.locals.machineClient ? `machine:${res.locals.machineClient.id}` : "browser";
  };

  let clinicBinding;
  const ensureClinicBinding = () => {
    if (!identity.clinicId) return Promise.resolve();
    if (!clinicBinding) clinicBinding = Promise.resolve().then(() => {
      if (typeof dataStore.bindClinic !== "function") throw new Error("Clinic storage cannot verify its binding");
      return dataStore.bindClinic(identity.clinicId);
    }).catch((error) => { clinicBinding = undefined; throw error; });
    return clinicBinding;
  };


  const rateLimit = (limit) => createRateLimiter({ limit, windowMs: limits.rateWindowMs });
  const chatLimiter = rateLimit(limits.chatPerWindow);
  const uploadLimiter = rateLimit(limits.uploadPerWindow);

  // check is sessions.touch (refreshes the idle timer) or sessions.has.
  const requireSession = (check) => (req, res, next) => {
    if (check(req.body?.sessionId ?? req.query.sessionId, owner(res))) return next();
    res.status(403).json({
      code: "SESSION_UNAVAILABLE",
      error: "Unknown or expired session; request one from POST /api/session",
    });
  };
  const activeSession = requireSession(sessions.touch);
  const knownSession = requireSession(sessions.has);

  // Streams one agent turn: scrubs text, audits tool calls, and aborts the
  // turn once it uses more tools than allowed.
  async function streamTurn(session, prompt, send, audited) {
    const scrubber = createStreamScrubber();
    const sendText = (delta) => delta && send({ type: "text", delta });
    let toolCalls = 0;

    const unsubscribe = session.subscribe((event) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        sendText(scrubber.push(event.assistantMessageEvent.delta));
      } else if (event.type === "tool_execution_start") {
        audit.toolCall({ tool: event.toolName, args: event.args, ...audited });
        send({ type: "tool_start", toolName: event.toolName });
        if (++toolCalls === limits.maxToolCallsPerTurn + 1) session.abort();
      } else if (event.type === "tool_execution_end") {
        send({ type: "tool_end", toolName: event.toolName, isError: event.isError });
      }
    });

    const tooManyToolCalls = () => toolCalls > limits.maxToolCallsPerTurn;
    try {
      await session.prompt(prompt);
    } catch (err) {
      if (!tooManyToolCalls()) throw err;
    } finally {
      unsubscribe();
    }
    sendText(scrubber.flush());
    if (tooManyToolCalls()) throw new Error(`Stopped: the agent tried to use more than ${limits.maxToolCallsPerTurn} tools in one turn`);
  }

  app.use(checkHost);
  app.get("/livez", (_req, res) => res.set("Cache-Control", "no-store").json({ status: "ok" }));

  // /health remains a readiness alias for existing deployment probes.
  const checkStorage = async () => {
    await ensureClinicBinding();
    if (dataStore.checkReady) return dataStore.checkReady();
    return Promise.all([dataStore.listPatients(), dataStore.listVisits()]);
  };
  let checkingStorage;
  app.get(["/health", "/readyz"], async (_req, res) => {
    res.set("Cache-Control", "no-store");
    if (isDraining()) return res.status(503).json({ status: "unavailable" });
    checkingStorage ??= Promise.resolve().then(checkStorage)
      .then(() => true, () => false).finally(() => { checkingStorage = undefined; });
    let timer;
    try {
      const ready = await Promise.race([
        checkingStorage,
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), 1000); }),
      ]);
      if (!ready || isDraining()) return res.status(503).json({ status: "unavailable" });
      return res.json({ status: "ok" });
    } finally {
      clearTimeout(timer);
    }
  });

  if (staffOidc) {
    app.get("/auth/login", (req, res) => staffOidc.login(req, res));
    app.get("/auth/callback", (req, res) => staffOidc.callback(req, res));
    app.get("/", (req, res, next) => staffOidc.actorFor(req).type === "staff" ? next() : res.redirect(302, "/auth/login"));
  }

  api.use(checkApi);
  api.use(async (_req, res, next) => {
    try {
      await ensureClinicBinding();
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

  // The only source of session ids. Passing a still-valid id resumes it.
  if (staffOidc) post("/logout", [], (req, res) => staffOidc.logout(req, res));
  post("/session", ["chat", "upload"], (req, res) => {
    const requested = req.body?.sessionId;
    res.json({ sessionId: sessions.touch(requested, owner(res)) ? requested : sessions.issue(owner(res)) });
  });

  // --- Read-only data views (bypass the agent; safe direct reads for the UI) ---

  get("/patients", ["read"], async (_req, res) => {
    try {
      audit.activity({ action: "patient_list_read", actor: res.locals.actor, source: "http" });
      res.json((await dataStore.listPatients()).map((p) => ({ ...summarizePatient(p), flagged: flagged(p) })));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // The only way to see owner phone/email/address; it never passes through the model.
  get("/patients/:id/contact", ["contact"], async (req, res) => {
    try {
      const patient = await dataStore.findPatient({ id: req.params.id });
      if (!patient) {
        res.status(404).json({ error: "Patient not found" });
        return;
      }
      audit.activity({ action: "patient_contact_read", actor: res.locals.actor, source: "http", recordId: patient.id });
      res.json({ id: patient.id, owner: patient.owner });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  get("/visits", ["read"], async (req, res) => {
    try {
      audit.activity({ action: "visit_list_read", actor: res.locals.actor, source: "http" });
      const visits = await dataStore.listVisits();
      const filtered = req.query.patientId ? visits.filter((v) => v.patientId === req.query.patientId) : visits;
      res.json(filtered.map((v) => ({ ...v, flagged: flagged(v) })));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Only errors flagged `expose` show their message to the client; everything else is logged and sent generically.
  const failVeterinarianRequest = (res, err) => {
    if (err.cause || !err.expose) console.error(`veterinarians: ${err.message}${err.cause ? ` (${err.cause.message})` : ""}`);
    res.status(err.status ?? 500).json({ error: err.expose ? err.message : "Internal server error" });
  };

  get("/veterinarians", ["read"], async (_req, res) => {
    try {
      audit.activity({ action: "veterinarian_list_read", actor: res.locals.actor, source: "http" });
      res.json(await veterinarians.list());
    } catch (err) {
      failVeterinarianRequest(res, err);
    }
  });

  // --- Staff action: picking a vet in the UI is human-initiated, so it skips the agent and the approval gate ---

  post("/patients/:id/assign-veterinarian", ["assignment"], async (req, res) => {
    try {
        res.json(await assignVeterinarian({ dataStore, roster: veterinarians, patientId: req.params.id, input: req.body, context: { source: "ui", actor: res.locals.actor } }));
    } catch (err) {
      failVeterinarianRequest(res, err);
    }
  });

  // --- Chat: streams NDJSON events from the pi agent session ---

  post("/chat", ["chat"], chatLimiter, activeSession, async (req, res) => {
    const { message, sessionId } = req.body;

    if (typeof message !== "string" || !message.trim()) {
      res.status(400).json({ error: "message is required" });
      return;
    }
    if (message.length > limits.maxMessageChars) {
      res.status(413).json({ error: `message is too long (limit ${limits.maxMessageChars} characters)` });
      return;
    }

    const send = openStream(res, sessionId);
    const audited = { sessionId, ip: req.ip, source: "chat", actor: res.locals.actor };
    audit.screenText({ text: message, ...audited });

    try {
      const session = await getSession(sessionId, "chat", res.locals.actor);
      send({ type: "session", sessionId });
      await streamTurn(session, message, send, audited);
      send({ type: "done" });
    } catch (err) {
      send({ type: "error", message: err.message });
    } finally {
      res.end();
    }
  });

  // --- Approval gate: changes the agent proposes wait here until staff decide ---

  get("/actions", [], knownSession, (req, res) => {
    audit.activity({ action: "approval_queue_read", actor: res.locals.actor, source: "http" });
    res.json(approvals.listForStaff(req.query.sessionId, sessions.isMachine));
  });

  for (const decision of ["approve", "reject"]) {
    post(`/actions/:id/${decision}`, [], knownSession, async (req, res) => {
      const { sessionId } = req.body;
      try {
        const proposalSession = approvals.sessionForStaff(req.params.id, sessionId, sessions.isMachine);
        const found = proposalSession && await approvals[decision](proposalSession, req.params.id, res.locals.actor);
        if (found && decision === "reject") audit.approvalRejected({ sessionId: proposalSession, ip: req.ip, actionId: req.params.id, actor: res.locals.actor });
        if (found) res.json({ status: decision === "approve" ? "approved" : "rejected" });
        else res.status(404).json({ error: "No pending action found for this session (it may have expired)" });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    });
  }

  // --- Upload: structured CSV/JSON is validated and previewed, then written by code (no LLM) ---

  post("/upload", ["upload"], uploadLimiter, activeSession, async (req, res) => {
    const { content, sessionId } = req.body;
    const filename = sanitizeFilename(req.body.filename);

    if (typeof content !== "string" || !content.trim()) {
      res.status(400).json({ error: "content is required" });
      return;
    }

    let upload;
    try {
      upload = parseUpload(filename, content);
    } catch (err) {
      res.status(400).json({ error: `Could not parse ${filename || "file"}: ${err.message}` });
      return;
    }

    if (upload.records?.length === 0) {
      res.status(400).json({ error: "No records found in file" });
      return;
    }

    const send = openStream(res, sessionId);

    try {
      send({ type: "session", sessionId });
      if (upload.records) {
        const plan = await planIntake(dataStore, upload.records);
        const pendingId = plan.items.length ? pendingIntakes.add(sessionId, plan) : null;
        send({ type: "parsed", count: upload.records.length });
        send({ type: "preview", pendingId, ...previewIntake(plan) });
      } else {
        const session = await getSession(sessionId, "intake", res.locals.actor);
        const audited = { sessionId, ip: req.ip, source: "intake", actor: res.locals.actor };
        audit.screenText({ text: upload.text, ...audited });
        await streamTurn(session, buildTextIntakePrompt(upload.text), send, audited);
      }
      send({ type: "done" });
    } catch (err) {
      send({ type: "error", message: err.message });
    } finally {
      res.end();
    }
  });

  post("/upload/confirm", ["upload"], knownSession, async (req, res) => {
    const { sessionId, pendingId } = req.body;
    const plan = typeof pendingId === "string" ? pendingIntakes.take(sessionId, pendingId) : null;

    if (!plan) {
      res.status(404).json({ error: "No pending intake found for this session (it may have expired)" });
      return;
    }

    const send = openStream(res, sessionId);

    try {
      send({ type: "session", sessionId });
      send({ type: "summary", ...(await commitIntake(dataStore, plan, { source: "upload-confirm", sessionId, actor: res.locals.actor })) });
      send({ type: "done" });
    } catch (err) {
      send({ type: "error", message: err.message });
    } finally {
      res.end();
    }
  });

  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(err.status ?? 500).json({ error: err.expose ? err.message : "Internal server error" });
  });

  return app;
}

export function start({
  snapshotIntervalMs = Number(process.env.BACKUP_INTERVAL_MS) || 60 * 60 * 1000,
  shutdownTimeoutMs = Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10 * 1000,
} = {}) {
  const port = resolveListenPort();
  const host = resolveListenHost();
  assertSafeAgentSettings();
  let draining = false;
  const audit = createAudit();
  const systemActor = createClinicIdentity(process.env).system("backup");
  const snapshot = async () => {
    try {
      const result = await store.snapshot();
      audit.systemEvent({ action: "scheduled_backup", outcome: "success", actor: systemActor });
      return result;
    } catch (error) {
      audit.systemEvent({ action: "scheduled_backup", outcome: "failure", actor: systemActor });
      throw error;
    }
  };
  const app = createApp({ env: { ...process.env, HOST: host, PORT: String(port) }, audit, isDraining: () => draining });
  const server = app.listen(port, host, () => {
    const address = server.address();
    const hostname = address.family === "IPv6" ? `[${address.address}]` : address.address;
    log(`Vet clinic agent front end running at http://${hostname}:${address.port}`);
    setInterval(() => snapshot().catch((err) => logError(`backup: scheduled snapshot failed: ${err.message}`)), snapshotIntervalMs).unref();
  });
  server.once("error", (err) => {
    logError(`Could not listen on configured HOST and PORT ${port}: ${err.code ?? "listener error"}`);
    process.exitCode = 1;
  });
  installShutdown(server, { snapshot, timeoutMs: shutdownTimeoutMs, onDrain: () => { draining = true; } });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { start(); } catch (err) {
    logError(err.message);
    process.exitCode = 1;
  }
}
