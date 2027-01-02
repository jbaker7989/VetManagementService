#!/usr/bin/env node
// Local stdio MCP server exposing the clinic's patient/visit data to any
// MCP-speaking client (e.g. Claude Desktop). Reads and clinic-scoped bulk intake use the same
// storage authority as the Express app. Every write needs a clinic identity (VET_CLINIC_ID, #208);
// upserts go over HTTP to its staff approval gate.
// See SKILL.md in this folder for setup and tool docs.
//
// #17: one stdio connection is one durable workflow run (workflow.run_start/run_end) executed by the
// configured integration identity. Every tool call is a durable workflow.tool_start; reads commit the
// ACTUAL returned scope (workflow.tool_result) before the client receives data, mutations carry the run
// and tool-call causation, and failures are durable closed-code outcomes. Audit evidence is written to
// the clinic authority only: stdout carries MCP protocol frames only, diagnostics go to stderr.

import "./stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createMcpAudit, startIdleSweep } from "./audit.js";
import { InvalidIntegerSetting } from "../../lib/envConfig.js";
import { logError } from "../../lib/log.js";
import { logHiddenError, publicMessage } from "../../lib/publicError.js";
import { createStore } from "../../lib/store.js";
import { configuredAuthority } from "../../lib/storage/select.js";
import { commitIntake, parseUpload, planIntake, sanitizeFilename } from "../../lib/intake.js";
import {
  findPatientForModel,
  listPatientsForModel,
  listVisitsForModel,
  MAX_LIST_RESULTS,
  patientViewIds,
  redactPatient,
  toDataBlock,
} from "../../lib/modelViews.js";
import { patientFields, visitFields } from "../../lib/schema.js";
import { createClinicIdentity } from "../../lib/clinicIdentity.js";
import { MCP_DIRECT_WRITES_REMOVED, MCP_WRITE_NEEDS_CLINIC, mcpDirectWritesSet } from "../../lib/startupChecks.js";
import { assertClinicConfiguration } from "../../lib/clinicBindingGuard.js";
import { boundedScope } from "../../lib/auditEvents.js";
import { WorkflowAuditUnavailable, createWorkflowAudit, reasonFor, recoverExpiredRuns } from "../../lib/workflowAudit.js";
import { DEFAULT_RUN_LEASE_MS, leaseMsFrom } from "../../lib/leases.js";
import { awaitIntegrationProposal, holdSensitiveUpdates, verifyMcpIdentity, mcpPermissions, safeIntakeRows, TOOL_PERMISSIONS } from "../../lib/integrationProposals.js";

let audit, auditWindowMs;
try {
  ({ audit, windowMs: auditWindowMs } = createMcpAudit(process.env));
} catch (error) {
  if (error instanceof InvalidIntegerSetting) logError(error.message);
  else logHiddenError(error, { context: "vet-clinic-mcp: audit tracker startup failed", log: logError });
  await new Promise((resolve) => process.stderr.write("", resolve));
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = path.resolve(__dirname, "..");
const MEMORY_DIR = process.env.VET_DATA_DIR ? path.resolve(process.env.VET_DATA_DIR) : path.join(AGENT_DIR, "memory");
if (process.env.VET_CLINIC_ID && process.env.VET_DATA_DIR && !path.isAbsolute(process.env.VET_DATA_DIR)) {
  throw new Error("VET_DATA_DIR must be an absolute path when VET_CLINIC_ID is configured");
}
const identity = createClinicIdentity(process.env);
if (identity.clinicId && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(process.env.VET_MCP_INTEGRATION_ID ?? "")) {
  throw new Error("VET_MCP_INTEGRATION_ID is required for clinic-scoped MCP deployments");
}
const permissions = mcpPermissions(process.env.VET_MCP_PERMISSIONS);
// #208 DEP-03: there is no unscoped direct-write mode in any VET_MODE. The removed variable is reported once and ignored.
if (mcpDirectWritesSet(process.env)) console.error(`vet-clinic-mcp: ${MCP_DIRECT_WRITES_REMOVED}`);
if (identity.clinicId && permissions.has("propose") && (process.env.VET_MCP_API_URL || process.env.VET_MCP_API_TOKEN)) {
  try {
    await verifyMcpIdentity({ url: process.env.VET_MCP_API_URL, token: process.env.VET_MCP_API_TOKEN,
      integrationId: process.env.VET_MCP_INTEGRATION_ID, clinicId: identity.clinicId });
  } catch (error) {
    if (error?.expose === true) console.error(`vet-clinic-mcp: refusing to start: ${error.message}`);
    else logHiddenError(error, { context: "vet-clinic-mcp: identity verification failed", log: logError });
    process.exit(1);
  }
}
const actor = identity.clinicId
  ? identity.machine({ id: process.env.VET_MCP_INTEGRATION_ID, permissions })
  : identity.anonymous();

// #211: production storage is PostgreSQL only; the refusal comes before any store or SQLite file exists.
let authority;
try {
  authority = configuredAuthority();
} catch (error) {
  console.error(`vet-clinic-mcp: refusing to start: ${error.expose ? error.message : "storage configuration is invalid"}`);
  process.exit(1);
}
const store = createStore({
  patientsPath: path.join(MEMORY_DIR, "patients.json"),
  visitsPath: path.join(MEMORY_DIR, "visits.json"),
  authority,
});

const server = new McpServer({ name: "vet-clinic-mcp", version: "1.0.0" });

const sessionId = crypto.randomUUID(); // one stdio connection = one session

function textResult(value) {
  return { content: [{ type: "text", text: toDataBlock(value) }] };
}

// #87 (K3): only exposed or allowlisted errors reach the MCP client; stderr gets reviewed metadata.
function errorResult(err, tool) {
  const message = publicMessage(err, "The request could not be completed. Nothing was saved.", {
    context: `mcp tool ${tool}`, correlationId: mcpRun?.runId, log: logError,
  });
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

// The integration itself executes MCP operations; it is also the run's initiator. The run holds a
// persisted lease renewed by a heartbeat, so another process can recover it after a crash (#17).
const leaseMs = leaseMsFrom(process.env.VET_WORKFLOW_LEASE_MS, DEFAULT_RUN_LEASE_MS);
const workflow = createWorkflowAudit({ dataStore: store, executor: actor, diagnostics: (message) => console.error(message), leaseMs });
let mcpRun; // started once the clinic binding has been verified (below)
let heartbeat;

const inputError = (message) => Object.assign(new Error(message), { status: 400, expose: true });
const leaseLost = () => Object.assign(new Error("Workflow lease lost; reconnect"), { code: "LEASE_FENCED" });

// Durable tool call: start event first, then the operation; an unrecorded failure is recorded here.
async function traced(tool, fn) {
  // #25: without a configured clinic another process may bind this volume after startup, so the guard
  // runs again before every call (as server.js does); a bound volume is never served anonymously.
  if (!identity.clinicId) await assertClinicConfiguration({ dataStore: store, clinicId: null });
  if (fencedExit) throw leaseLost();
  let operation;
  try {
    operation = await workflow.toolStart(mcpRun, { tool });
  } catch (error) {
    if (error?.code === "LEASE_FENCED") { setImmediate(stopFenced); throw leaseLost(); }
    throw error;
  }
  try {
    if (!permissions.has(TOOL_PERMISSIONS[tool])) {
      await workflow.toolOutcome(mcpRun, operation, { outcome: "denied", reason: "permission_denied" });
      throw Object.assign(new Error(`Permission ${TOOL_PERMISSIONS[tool]} required`), { workflowOutcomeRecorded: true, expose: true });
    }
    return await fn(operation);
  } catch (error) {
    if (error?.code === "LEASE_FENCED") { setImmediate(stopFenced); throw leaseLost(); }
    if (!(error instanceof WorkflowAuditUnavailable) && !error.workflowOutcomeRecorded) {
      await workflow.toolOutcome(mcpRun, operation, { outcome: "failure", reason: reasonFor(error) }).catch(() => {});
    }
    throw error;
  }
}

const disclosed = (tool, collection, read, idsOf = (rows) => rows.map((row) => row.id)) =>
  traced(tool, (operation) => workflow.disclose(mcpRun, operation, { collection, read, idsOf }));

const mutationContext = (operation) => ({
  source: "mcp", sessionId, actor, runId: mcpRun.runId, requestId: operation.operationId, causationId: operation.startEventId,
  lease: mcpRun.lease,
});

// #208: every write tool needs a clinic identity, in every mode. The refusal is a durable denial and saves nothing.
async function requireClinic(operation) {
  if (identity.clinicId) return;
  await workflow.toolOutcome(mcpRun, operation, { outcome: "denied", reason: "unauthenticated" });
  throw Object.assign(inputError(MCP_WRITE_NEEDS_CLINIC), { workflowOutcomeRecorded: true });
}

// Upserts are always proposals to the web app's staff approval gate (#78); nothing here writes the store directly.
const proposed = (tool, params, collection, view = record => record) => {
  return traced(tool, async operation => {
    await requireClinic(operation);
    const result = await awaitIntegrationProposal({ url: process.env.VET_MCP_API_URL, token: process.env.VET_MCP_API_TOKEN, tool, params });
    await workflow.toolOutcome(mcpRun, operation, {
      outcome: result.status === "approved" ? "success" : result.status === "rejected" ? "denied" : "failure",
      reason: result.status === "approved" ? "approved" : result.status === "rejected" ? "rejected" : result.status === "expired" ? "expired" : "error",
      ...(result.record ? { scope: boundedScope([result.record.id], { collection }) } : {}),
    });
    return { ...result, ...(result.record ? { record: view(result.record) } : {}) };
  });
};

// A fenced lease means this run was recovered by another process (this one stalled or lost storage):
// stop serving at once. Nothing more is written under the terminated run; the client must reconnect.
let fencedExit;
function stopFenced() {
  fencedExit ??= (async () => {
    stopAuditSweep();
    clearInterval(heartbeat);
    console.error("vet-clinic-mcp: workflow lease lost; stopping (lease_expired)");
    await store.close?.().catch(() => {});
    process.exit(2);
  })();
  return fencedExit;
}

// Every tool runs through here so each call is audited the same way. #245: the shared sink (lib/audit.js) logs tool
// identity and reviewed field names and counts to stderr, never argument values (bulk_intake's filename and content too).
async function run(tool, args, fn) {
  audit.toolCall({ tool, args, sessionId, source: "mcp", actor });
  try {
    return textResult(await fn());
  } catch (err) {
    return errorResult(err, tool);
  }
}

server.registerTool(
  "list_patients",
  {
    title: "List Patients",
    description: `List patient (pet) records on file: id, pet name, species and owner first name only, up to ${MAX_LIST_RESULTS}.`,
    inputSchema: {},
  },
  async () => run("list_patients", {}, () => disclosed("list_patients", "patients", () => listPatientsForModel(store))),
);

server.registerTool(
  "find_patient",
  {
    title: "Find Patient",
    description:
      "Look up a single patient by id, or by pet name (optionally narrowed by owner name). " +
      "If several patients match the name, the result is { ambiguous: true, candidates } with each one's id, species, " +
      "breed and owner first name instead of a record: ask staff which patient is meant, then look it up by id. " +
      "Owner phone, email and address are withheld.",
    inputSchema: {
      id: z.string().describe("Patient id, e.g. p-0001").optional(),
      name: z.string().describe("Pet's name").optional(),
      ownerName: z.string().describe("Owner's name, to disambiguate").optional(),
    },
  },
  async (params) => run("find_patient", params, () =>
    disclosed("find_patient", "patients", () => findPatientForModel(store, params), patientViewIds)), // #89: every candidate
);

server.registerTool(
  "upsert_patient",
  {
    title: "Create/Update Patient",
    description:
      "Create a new patient record, or update an existing one by passing its id. Omit id to create. " +
      "Follow the clinic's data model in brain.md: ask for any required field you don't have instead of inventing one.",
    inputSchema: patientFields,
  },
  async (params) => run("upsert_patient", params, () =>
    proposed("upsert_patient", params, "patients", redactPatient)),
);

server.registerTool(
  "list_visits",
  {
    title: "List Visits",
    description: `List visit records, optionally filtered to a single patient, up to ${MAX_LIST_RESULTS}.`,
    inputSchema: {
      patientId: z.string().describe("Only return visits for this patient id").optional(),
    },
  },
  async (params) => run("list_visits", params, () => disclosed("list_visits", "visits", () => listVisitsForModel(store, params.patientId))),
);

server.registerTool(
  "upsert_visit",
  {
    title: "Create/Update Visit",
    description:
      "Create a new visit, or update an existing one by passing its id. Omit id to create a new visit " +
      "(intake). treatmentLog/medications entries you pass are APPENDED to the existing log, never replacing it. " +
      "costs, if passed, REPLACES the full cost list; every line needs a type. The server adds the office " +
      "charge (a percentage of the 'vet-fee' lines) and recomputes totalCost automatically.",
    inputSchema: visitFields,
  },
  async (params) => run("upsert_visit", params, () =>
    proposed("upsert_visit", params, "visits")),
);

server.registerTool(
  "bulk_intake",
  {
    title: "Bulk Intake",
    description:
      "Create/update patient records in bulk from already-structured CSV or JSON text (e.g. a spreadsheet export). " +
      "Each row/object is written via upsert_patient as-is — no LLM judgement is applied, so rows must already use " +
      "the patient field names from brain.md (name, species, breed, sex, owner.name, owner.phone, etc.).",
    inputSchema: {
      filename: z.string().describe("Original filename, used only to guess CSV vs JSON").optional(),
      content: z.string().describe("Raw CSV or JSON text content"),
    },
  },
  async ({ filename, content }) => {
    const name = sanitizeFilename(filename);
    return run("bulk_intake", { filename: name, content }, () => traced("bulk_intake", async (operation) => {
      // #208: refused before the content is parsed; an unscoped process never processes uploaded rows.
      await requireClinic(operation);
      let upload;
      try {
        upload = parseUpload(name, content);
      } catch (err) {
        throw inputError(err instanceof SyntaxError ? "Content is not valid JSON" : err.message); // JSON.parse text quotes the content
      }
      if (!upload.records) throw inputError("Content is not structured CSV or JSON patient data");
      if (upload.records.length === 0) throw inputError("No records found in file");

      // Each row commits with its own derived request ID and this tool call as causation (lib/intake.js rowContext).
      // #78: rows supplying a sensitive field are skipped as needing a staff proposal (an upsert tool). #208 follow-up
      // (as #88): so are updates that change an existing patient's weight or owner phone, email or address.
      const { allowed, needsProposal } = safeIntakeRows(upload.records);
      const plan = await holdSensitiveUpdates(store, await planIntake(store, allowed.map(item => item.record)));
      plan.items = plan.items.map(item => ({ ...item, row: allowed[item.row - 1].row }));
      plan.rejected = [...plan.rejected.map(item => ({ ...item, row: allowed[item.row - 1].row })), ...needsProposal];
      const summary = await commitIntake(store, plan, mutationContext(operation));
      await workflow.toolOutcome(mcpRun, operation, {
        scope: boundedScope(summary.patients.map((patient) => patient.id), { collection: "patients" }),
        metadata: { createdCount: summary.created, updatedCount: summary.updated, rejectedCount: summary.rejected.length },
      });
      return summary;
    }));
  },
);

// #25 guard first: a clinic-bound volume is never served without (or with a different) clinic
// configuration. Nothing is read, bound or answered until the guard and the durable run start succeed.
try {
  await assertClinicConfiguration({ dataStore: store, clinicId: identity.clinicId });
  if (identity.clinicId) await store.bindClinic(identity.clinicId);
  // Operator restart entry: runs of crashed or stalled MCP connections whose leases expired are closed
  // by the trusted recovery principal. Live connections keep renewing and are never touched.
  await recoverExpiredRuns({ dataStore: store, actor: identity.system("recovery") })
    .catch((error) => console.error(`vet-clinic-mcp: expired run recovery failed (${reasonFor(error)})`));
  mcpRun = await workflow.startRun({ initiator: actor, executor: actor, source: "mcp", runId: sessionId });
} catch (error) {
  console.error(`vet-clinic-mcp: refusing to start (${reasonFor(error)})`);
  await new Promise((resolve) => process.stderr.write("", resolve));
  process.exit(1);
}

const stopAuditSweep = startIdleSweep(audit, auditWindowMs);

// Heartbeat at a third of the lease: two consecutive failures still leave time before expiry. A busy or
// briefly unavailable store is retried on the next beat; a fenced lease stops the process.
heartbeat = setInterval(() => {
  workflow.renewRun(mcpRun).catch((error) => {
    if (error?.code === "LEASE_FENCED") stopFenced();
    else console.error(`vet-clinic-mcp: lease renewal failed (${reasonFor(error)})`);
  });
}, Math.max(10, Math.floor(leaseMs / 3)));
heartbeat.unref();

// The run ends durably when the client disconnects or the process is asked to stop (bounded wait).
let ending;
function endRunAndExit(reason) {
  stopAuditSweep();
  clearInterval(heartbeat);
  ending ??= Promise.race([
    workflow.endRun(mcpRun, { outcome: "success", ...(reason ? { reason } : {}) }).catch(() => console.error("vet-clinic-mcp: run end not recorded")),
    new Promise((resolve) => setTimeout(resolve, 2000).unref()),
  ]).then(() => store.close?.()).catch(() => {}).finally(() => process.exit(0));
  return ending;
}
process.stdin.once("end", () => endRunAndExit());
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => endRunAndExit("shutdown"));

const transport = new StdioServerTransport();
await server.connect(transport);
