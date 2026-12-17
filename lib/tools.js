import { Type } from "typebox";
import { z } from "zod";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { defineTool } from "@earendil-works/pi-coding-agent";
import {
  findPatientForModel,
  listPatientsForModel,
  listVisitsForModel,
  MAX_LIST_RESULTS,
  redactPatient,
  toDataBlock,
} from "./modelViews.js";
import { patientFields, visitFields } from "./schema.js";
import { costsError } from "./billing.js";
import { boundedScope } from "./auditEvents.js";
import { WorkflowAuditUnavailable } from "./workflowAudit.js";

// The agent gets NO filesystem or shell tools — only this narrow, validated
// set of operations on patients.json / visits.json via lib/store.js. This
// keeps a publicly reachable chat box from ever reaching bash/edit/write.
// TOOL_NAMES is the single allowlist per session context: intake sessions
// (free-text uploads) can only propose changes, so injected text has no way to
// read records back out. Writes always go through the approval gate.
export const TOOL_NAMES = {
  chat: ["list_patients", "find_patient", "upsert_patient", "list_visits", "upsert_visit"],
  intake: ["upsert_patient", "upsert_visit"],
};

const fromShape = (shape) => Type.Unsafe(toJsonSchemaCompat(z.object(shape)));

const result = (value) => ({
  content: [{ type: "text", text: typeof value === "string" ? value : toDataBlock(value) }],
  details: {},
});

const AUDIT_UNAVAILABLE_READ = "Audit storage unavailable; no clinic data was returned. Try again later.";
const AUDIT_UNAVAILABLE_WRITE = "Change cancelled: audit storage unavailable. Nothing was saved.";
const WITHHELD = "Change saved after staff approval; the saved record is withheld because audit storage is unavailable.";
const COLLECTION = { upsert_patient: "patients", upsert_visit: "visits" };

// propose(tool, params, trace) -> { approved, record } | { approved, reason }, see lib/approvalGate.js
// trace ({ workflow, currentRun }) is #17 tracing: when the session has a current run, every tool call is
// durable (workflow.tool_start), reads commit their actual returned scope BEFORE the model receives data,
// and writes link their proposal to the call. Without a run the tools behave exactly as before.
export function createVetTools(store, propose, context, { workflow, currentRun } = {}) {
  const outcomeResult = (outcome, view = (record) => record) => {
    if (outcome.approved && !outcome.record) return result(WITHHELD);
    return result(outcome.approved ? view(outcome.record) : `Change cancelled: ${outcome.reason}. Nothing was saved.`);
  };
  const tracedRun = () => (workflow ? currentRun?.() ?? null : null);

  async function read(name, toolCallId, collection, fetch, idsOf) {
    const run = tracedRun();
    if (!run) return result(await fetch());
    try {
      const operation = await workflow.toolStart(run, { tool: name, toolCallId });
      return result(await workflow.disclose(run, operation, { collection, read: fetch, idsOf }));
    } catch (error) {
      return result(error instanceof WorkflowAuditUnavailable ? AUDIT_UNAVAILABLE_READ : `The ${name} tool failed; no data was returned.`);
    }
  }

  // The untraced path calls propose synchronously (no await before it), as existing callers rely on.
  async function write(name, toolCallId, params, view) {
    const run = tracedRun();
    if (!run) return outcomeResult(await propose(name, params), view);
    let operation;
    try {
      operation = await workflow.toolStart(run, { tool: name, toolCallId });
    } catch {
      return result(AUDIT_UNAVAILABLE_WRITE);
    }
    const outcome = await propose(name, params, { run, operation });
    const saved = outcome.approved && outcome.record;
    try {
      await workflow.toolOutcome(run, operation, saved
        ? { scope: boundedScope([outcome.record.id], { collection: COLLECTION[name] }), metadata: { terminal: "approved" } }
        : { outcome: outcome.approved ? "success" : "denied", ...(outcome.code === "proposal_cap" ? { reason: "proposal_cap" } : {}) });
    } catch {
      if (saved) return result(WITHHELD);
    }
    return outcomeResult(outcome, view);
  }

  const list_patients = defineTool({
    name: "list_patients",
    label: "List Patients",
    description:
      `List patient (pet) records on file: id, pet name, species and owner first name only, up to ${MAX_LIST_RESULTS}. ` +
      "Use find_patient for one patient's full record.",
    parameters: Type.Object({}),
    execute: async (toolCallId) => read("list_patients", toolCallId, "patients", () => listPatientsForModel(store), (rows) => rows.map((row) => row.id)),
  });

  const find_patient = defineTool({
    name: "find_patient",
    label: "Find Patient",
    description:
      "Look up a single patient by id, or by pet name (optionally narrowed by owner name). " +
      "Owner phone, email and address are withheld.",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "Patient id, e.g. p-0001" })),
      name: Type.Optional(Type.String({ description: "Pet's name" })),
      ownerName: Type.Optional(Type.String({ description: "Owner's name, to disambiguate" })),
    }),
    execute: async (toolCallId, params) => read("find_patient", toolCallId, "patients", () => findPatientForModel(store, params), (patient) => (patient ? [patient.id] : [])),
  });

  const upsert_patient = defineTool({
    name: "upsert_patient",
    label: "Create/Update Patient",
    description:
      "Propose creating a new patient record, or updating an existing one by passing its id. Omit id to create. " +
      "Staff must approve the change before it is saved; the result says whether they did. " +
      "Follow brain.md: ask for any required field you don't have instead of inventing one.",
    parameters: fromShape(patientFields),
    execute: async (toolCallId, params) => write("upsert_patient", toolCallId, params, redactPatient),
  });

  const list_visits = defineTool({
    name: "list_visits",
    label: "List Visits",
    description: `List visit records, optionally filtered to a single patient, up to ${MAX_LIST_RESULTS}.`,
    parameters: Type.Object({
      patientId: Type.Optional(Type.String({ description: "Only return visits for this patient id" })),
    }),
    execute: async (toolCallId, params) => read("list_visits", toolCallId, "visits", () => listVisitsForModel(store, params.patientId), (rows) => rows.map((row) => row.id)),
  });

  const upsert_visit = defineTool({
    name: "upsert_visit",
    label: "Create/Update Visit",
    description:
      "Propose creating a new visit, or updating an existing one by passing its id. Omit id to create a new visit " +
      "(intake). Staff must approve the change before it is saved; the result says whether they did. " +
      "treatmentLog/medications entries you pass are APPENDED to the existing log, never replacing it. " +
      "costs, if passed, REPLACES the full cost list; every line needs a type. The server adds the office " +
      "charge (a percentage of the 'vet-fee' lines) and recomputes totalCost automatically.",
    parameters: fromShape(visitFields),
    execute: async (toolCallId, params) => {
      // The agent's schema check is JSON Schema only, so the cents and line-count rules are checked here,
      // before a proposal exists, so staff never review a bill that can't be saved.
      const problem = params.costs ? costsError(params.costs) : null;
      return problem ? result(problem) : write("upsert_visit", toolCallId, params);
    },
  });

  return [list_patients, find_patient, upsert_patient, list_visits, upsert_visit].filter((tool) =>
    TOOL_NAMES[context].includes(tool.name),
  );
}

// The tool set for one agent session. Proposals carry the session's trusted initiator (the run's, when a
// run is active) and the run/tool-call trace; the approval gate owns everything after that.
export function createSessionTools({ store, approvals, workflow, sessionId, context, actor, currentRun }) {
  return createVetTools(
    store,
    (tool, params, trace) => approvals.propose(sessionId, tool, params, context, trace?.run?.initiator ?? actor, trace),
    context,
    { workflow, currentRun },
  );
}
