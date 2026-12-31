import { agentRegistry } from "./agents/registry.js";
import { JOB_EVENTS } from "./agents/events.js";
import { AGENT_STATES, SWITCH_REASONS } from "./agents/switches.js";
// Versioned audit event construction and strict metadata allowlisting (#15).
// Events record WHO did WHAT to WHICH record and the outcome. They never carry
// clinical values, contact details, credentials, prompts, note bodies or raw
// errors: metadata holds field NAMES, counts and closed-vocabulary codes only.
// Protected before/after record revisions are stored separately and referenced
// by protectedRevisionRef (see lib/storage/sqliteAuthority.js).

import crypto from "node:crypto";

export const SCHEMA_VERSION = 1;
export const MAX_SCOPE_IDS = 100;
export const ACTION_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
export const OUTCOMES = Object.freeze(["success", "denied", "failure"]);
export const ACTOR_TYPES = Object.freeze(["staff", "integration", "system", "anonymous", "unknown"]);
export const UNKNOWN_ACTOR = Object.freeze({ type: "unknown", id: null, clinicId: null, role: null });

const CLINIC_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const CODE_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}(?:\.[A-Za-z][A-Za-z0-9_]{0,63})?$/;
const MAX_FIELDS = 64;
const MAX_COUNT = 1_000_000_000;

// Closed vocabularies: a free-form string would let a value leak into metadata.
export const METADATA_SOURCES = Object.freeze([
  "http", "oidc", "ui", "chat", "intake", "mcp", "upload-confirm", "cli", "system", "migration", "recovery", "test", "unknown",
  "workflow", // MA-15: event-triggered agent jobs
]);
export const METADATA_COLLECTIONS = Object.freeze(["patients", "visits", "veterinarians", "actions", "sessions"]);
export const METADATA_REASONS = Object.freeze([
  "not_found", "permission_denied", "unauthenticated", "invalid_request", "invalid_credentials", "expired",
  "clinic_mismatch", "rate_limited", "storage_unavailable", "audit_unavailable", "conflict", "rejected",
  "approved", "timeout", "logout", "login", "replay", "signature", "internal_error",
  // #16 HTTP denial and failure codes (lib/httpAudit.js)
  "host", "origin", "headers", "credential", "credential_expired", "scope", "session", "invalid", "error", "callback",
  // #17 workflow, recovery and delivery codes (lib/workflowAudit.js, lib/deliveryOutbox.js)
  "restart", "cancelled", "shutdown", "session_closed", "proposal_cap", "tool_limit", "agent_error", "unsupported",
  "unknown_outcome", "transport_error", "lease_expired", "out_of_scope",
  "provider_unavailable", "not_evaluated", "patient_deceased",
  // #73 deterministic Ask Rx refusals (workflow.run_end); "not_found" above also covers a patient missing at consult.
  "species_missing", "invalid_species",
  // #56 MA-14 agent hand-off refusals (lib/agents/handoff.js); "invalid", "timeout" and "clinic_mismatch" above also apply.
  "pair_not_allowed", "depth_exceeded", "cycle", "unknown_agent", "initiator_not_permitted", "budget_exhausted", "agent_off",
]);
export const METADATA_TRIGGERS = Object.freeze(["scheduled", "shutdown", "before-change", "before-restore", "before-revert", "manual"]);
// #17 closed vocabularies for agent/MCP workflow tracing and the external delivery boundary.
export const METADATA_TOOLS = Object.freeze([
  "list_patients", "find_patient", "upsert_patient", "list_visits", "upsert_visit", "bulk_intake",
  // Multi-agent: the clinic agent's hand-off tool and the Rx recommendation agent's FDA catalog tools.
  "consult_rx_agent", "search_approved_drugs", "get_approved_drug",
]);
// Agents that exchange messages (lib/agentMessages.js) and the kinds of message they exchange.
export const METADATA_AGENTS = agentRegistry.ids;
// MA-24: code that talks to an agent signs its own messages, so the permanent log never names an agent that did not
// take part. "ask-rx" is the veterinarian's Ask Rx route; "workflow" is the event-triggered job worker (MA-15).
// Rows written before MA-24 name "clinic" as the sender of Ask Rx requests; they are append-only and stay as written.
export const METADATA_PARTICIPANTS = Object.freeze([...METADATA_AGENTS, "ask-rx", "workflow"]);
export const METADATA_MESSAGE_KINDS = Object.freeze(["request", "response", "validation", "error"]);
export const METADATA_TERMINALS = Object.freeze(["approved", "rejected", "expired", "cancelled", "failed"]);
export const METADATA_DELIVERY_STATES = Object.freeze(["pending", "delivered", "partial", "failed", "unknown"]);
export const METADATA_CHANNELS = Object.freeze(["synthetic", "email", "sms", "fax", "web"]);

const COUNT_KEYS = Object.freeze([
  "fieldCount", "count", "createdCount", "updatedCount", "rejectedCount", "patientCount", "visitCount", "changeCount",
  "totalCount", "returnedCount", "offset", "nextOffset", "recordCount", "messageChars", "contentChars", "suppressedCount",
  "attempt", "deliveredCount", "failedCount", "checkpointSequence", "scannedCount", "toolCount",
  // #21 legacy history import run reconciliation
  "acceptedCount", "duplicateCount", "sourceCount",
  // #56 MA-14: the hop depth a hand-off attempted
  "depth",
]);
const ENUM_KEYS = Object.freeze({
  source: METADATA_SOURCES, collection: METADATA_COLLECTIONS, reason: METADATA_REASONS, trigger: METADATA_TRIGGERS,
  method: Object.freeze(["GET", "HEAD", "POST"]), format: Object.freeze(["csv", "json", "text"]), decision: Object.freeze(["approve", "reject"]),
  tool: METADATA_TOOLS, terminal: METADATA_TERMINALS, delivery: METADATA_DELIVERY_STATES, channel: METADATA_CHANNELS,
  fromAgent: METADATA_PARTICIPANTS, toAgent: METADATA_PARTICIPANTS, messageKind: METADATA_MESSAGE_KINDS,
  agentEvent: JOB_EVENTS, // #57: the event that caused an agent job (lib/agents/events.js)
  // #58 MA-16: an agent switch change, its previous state and the admin's reason (closed vocabularies).
  agentState: AGENT_STATES, previousState: AGENT_STATES, switchReason: SWITCH_REASONS,
});
// Arrays of field NAMES (never values).
const NAME_LIST_KEYS = Object.freeze(["fields", "filter", "required"]);
// Route templates or paths: identifiers only, no query strings.
const ROUTE_PATTERN = /^\/[A-Za-z0-9/:_.-]{0,127}$/;
// Nested objects are allowed only under these keys, validated with the same rules one level deep.
const CONTAINER_KEYS = Object.freeze(["page", "upload"]);
// #214 HA-10: the model that served an agent run, as configured ids only (lib/agentModel.js uses the same patterns).
const MODEL_ID_KEYS = Object.freeze({ provider: /^[A-Za-z0-9._-]{1,64}$/, model: /^[A-Za-z0-9._:/@+-]{1,128}$/ });
export const METADATA_KEYS = Object.freeze([...NAME_LIST_KEYS, ...COUNT_KEYS, ...Object.keys(ENUM_KEYS), "status", "route", ...CONTAINER_KEYS, ...Object.keys(MODEL_ID_KEYS)]);

const PUBLIC_INPUT_KEYS = new Set([
  "action", "outcome", "actor", "target", "scope", "requestId", "causationId", "runId", "initiator", "reviewer", "clinicId", "metadata",
]);

export class AuditValidationError extends Error {
  constructor(message, code = "AUDIT_INVALID", status = 400) {
    super(message);
    this.name = "AuditValidationError";
    this.code = code;
    this.status = status;
    this.expose = true;
  }
}

const invalid = (message) => { throw new AuditValidationError(message); };
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const countValue = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;

export function isToken(value) {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

export function validateToken(value, label) {
  if (!isToken(value)) invalid(`Invalid ${label}`);
  return value;
}

// Actors come from trusted server context. Absent actors become an explicit unknown, never an invented identity.
export function normalizeActor(actor, label = "actor") {
  if (actor === undefined || actor === null) return UNKNOWN_ACTOR;
  if (!plainObject(actor)) invalid(`Invalid ${label}`);
  for (const key of Object.keys(actor)) if (!["type", "id", "clinicId", "role", "scopes"].includes(key)) invalid(`Invalid ${label}`);
  const { type, id = null, clinicId = null, role = null, scopes } = actor;
  if (!ACTOR_TYPES.includes(type)) invalid(`Invalid ${label}`);
  if (id !== null && !isToken(id)) invalid(`Invalid ${label}`);
  if (clinicId !== null && (typeof clinicId !== "string" || !CLINIC_PATTERN.test(clinicId))) invalid(`Invalid ${label}`);
  if (role !== null && (typeof role !== "string" || !CODE_PATTERN.test(role))) invalid(`Invalid ${label}`);
  const normalized = { type, id, clinicId, role };
  if (scopes !== undefined) {
    if (!Array.isArray(scopes) || scopes.length > 16 || scopes.some((scope) => typeof scope !== "string" || !CODE_PATTERN.test(scope))) {
      invalid(`Invalid ${label}`);
    }
    normalized.scopes = [...scopes].sort();
  }
  return Object.freeze(normalized);
}

// Metadata is recursively allowlisted: unknown keys, unexpected nesting and free-form strings are rejected.
export function validateMetadata(metadata, depth = 0) {
  if (metadata === undefined || metadata === null) return {};
  if (!plainObject(metadata)) invalid("Invalid audit metadata");
  const result = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (NAME_LIST_KEYS.includes(key)) {
      if (!Array.isArray(value) || value.length > MAX_FIELDS ||
        value.some((name) => typeof name !== "string" || !FIELD_NAME_PATTERN.test(name))) invalid("Invalid audit metadata");
      result[key] = [...new Set(value)].sort();
    } else if (COUNT_KEYS.includes(key)) {
      if (!countValue(value)) invalid("Invalid audit metadata");
      result[key] = value;
    } else if (Object.hasOwn(ENUM_KEYS, key)) {
      if (!ENUM_KEYS[key].includes(value)) invalid("Invalid audit metadata");
      result[key] = value;
    } else if (key === "status") {
      if (!Number.isInteger(value) || value < 100 || value > 599) invalid("Invalid audit metadata");
      result[key] = value;
    } else if (key === "route") {
      if (typeof value !== "string" || !ROUTE_PATTERN.test(value)) invalid("Invalid audit metadata");
      result[key] = value;
    } else if (Object.hasOwn(MODEL_ID_KEYS, key) && depth === 0) {
      if (typeof value !== "string" || !MODEL_ID_KEYS[key].test(value)) invalid("Invalid audit metadata");
      result[key] = value;
    } else if (CONTAINER_KEYS.includes(key) && depth === 0) {
      result[key] = validateMetadata(value, depth + 1);
    } else {
      invalid("Invalid audit metadata");
    }
  }
  return result;
}

export function validateTarget(target) {
  if (!plainObject(target)) invalid("Invalid audit target");
  for (const key of Object.keys(target)) if (!["type", "id"].includes(key)) invalid("Invalid audit target");
  if (typeof target.type !== "string" || !CODE_PATTERN.test(target.type)) invalid("Invalid audit target");
  if (target.id !== null && target.id !== undefined && !isToken(target.id)) invalid("Invalid audit target");
  return { type: target.type, id: target.id ?? null };
}

// A bounded record scope; callers must not disclose records beyond what the event records.
export function validateScope(scope) {
  if (!plainObject(scope)) invalid("Invalid audit scope");
  for (const key of Object.keys(scope)) if (!["collection", "recordIds", "count", "truncated"].includes(key)) invalid("Invalid audit scope");
  const { collection, recordIds = [], count, truncated = false } = scope;
  if (collection !== undefined && !METADATA_COLLECTIONS.includes(collection)) invalid("Invalid audit scope");
  if (!Array.isArray(recordIds) || recordIds.length > MAX_SCOPE_IDS || recordIds.some((id) => !isToken(id))) invalid("Invalid audit scope");
  if (!countValue(count) || count < recordIds.length) invalid("Invalid audit scope");
  if (typeof truncated !== "boolean" || (!truncated && count !== recordIds.length)) invalid("Invalid audit scope");
  return { ...(collection ? { collection } : {}), recordIds: [...recordIds], count, truncated };
}

export function boundedScope(recordIds, { collection } = {}) {
  const ids = [...recordIds];
  return validateScope({
    ...(collection ? { collection } : {}), recordIds: ids.slice(0, MAX_SCOPE_IDS), count: ids.length, truncated: ids.length > MAX_SCOPE_IDS,
  });
}

// Field names (never values) that differ between two record revisions, flattened one level ("owner.phone").
export function changedFieldNames(before, after) {
  const names = new Set();
  const visit = (a, b, prefix) => {
    for (const key of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
      const left = a?.[key];
      const right = b?.[key];
      if (!prefix && plainObject(left ?? right) && (plainObject(left) || left == null) && (plainObject(right) || right == null)) {
        visit(left, right, `${key}.`);
      } else if (JSON.stringify(left) !== JSON.stringify(right)) {
        names.add(`${prefix}${key}`);
      }
    }
  };
  visit(before, after, "");
  return [...names].filter((name) => FIELD_NAME_PATTERN.test(name)).sort().slice(0, MAX_FIELDS);
}

// Validates caller input for the public appendAuditEvent boundary. Server-assigned fields
// (eventId, sequence, timestamp, schemaVersion, protectedRevisionRef) cannot be supplied.
export function validateAuditInput(input) {
  if (!plainObject(input)) invalid("Invalid audit event");
  for (const key of Object.keys(input)) if (!PUBLIC_INPUT_KEYS.has(key)) invalid("Invalid audit event");
  return input;
}

export function resolveEventClinic({ boundClinicId = null, clinicId, actor, initiator, reviewer }) {
  if (clinicId !== undefined && clinicId !== null && (typeof clinicId !== "string" || !CLINIC_PATTERN.test(clinicId))) {
    invalid("Invalid audit clinic");
  }
  const claimed = [clinicId, actor?.clinicId, initiator?.clinicId, reviewer?.clinicId].filter((value) => value !== undefined && value !== null);
  const effective = boundClinicId ?? claimed[0] ?? null;
  if (claimed.some((value) => value !== effective)) {
    throw new AuditValidationError("Audit identity does not match the clinic storage binding", "AUDIT_CLINIC_MISMATCH", 403);
  }
  return effective;
}

// Builds the versioned envelope (without sequence, which the authority assigns on commit).
export function buildAuditEvent(input, { boundClinicId = null, now = new Date(), eventId = crypto.randomUUID(), protectedRevisionRef } = {}) {
  validateAuditInput(input);
  const { action, outcome = "success", target, scope, runId } = input;
  if (typeof action !== "string" || !ACTION_PATTERN.test(action)) invalid("Invalid audit action");
  if (!OUTCOMES.includes(outcome)) invalid("Invalid audit outcome");
  // A collection read may name the record type as target ({ type }) alongside its bounded scope.
  // Authentication, logout and denial events may have neither: they disclose no record.
  const actor = normalizeActor(input.actor);
  const initiator = input.initiator === undefined ? undefined : normalizeActor(input.initiator, "initiator");
  const reviewer = input.reviewer === undefined ? undefined : normalizeActor(input.reviewer, "reviewer");
  const clinicId = resolveEventClinic({ boundClinicId, clinicId: input.clinicId, actor, initiator, reviewer });
  const requestId = input.requestId === undefined ? crypto.randomUUID() : validateToken(input.requestId, "requestId");
  const causationId = input.causationId === undefined ? requestId : validateToken(input.causationId, "causationId");
  if (runId !== undefined) validateToken(runId, "runId");
  if (protectedRevisionRef !== undefined) validateToken(protectedRevisionRef, "protectedRevisionRef");
  return {
    schemaVersion: SCHEMA_VERSION,
    eventId,
    timestamp: new Date(now).toISOString(),
    clinicId,
    actor,
    action,
    ...(target !== undefined ? { target: validateTarget(target) } : {}),
    ...(scope !== undefined ? { scope: validateScope(scope) } : {}),
    outcome,
    requestId,
    causationId,
    ...(runId !== undefined ? { runId } : {}),
    ...(initiator ? { initiator } : {}),
    ...(reviewer ? { reviewer } : {}),
    metadata: validateMetadata(input.metadata),
    ...(protectedRevisionRef !== undefined ? { protectedRevisionRef } : {}),
  };
}

// Stable JSON for idempotency fingerprints: key order does not change the fingerprint.
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function fingerprint(value) {
  return crypto.createHash("sha256").update(stableStringify(value)).digest("hex");
}

// Idempotency fingerprint for one operation. It binds the normalized input AND the trusted principals
// (actor, initiator, reviewer) and clinic, so a request ID can only be replayed by the same principals in
// the same clinic. Anyone else reusing it gets a conflict instead of the earlier protected result.
export function operationFingerprint({ operation, input, actor, initiator, reviewer, clinicId = null }) {
  return fingerprint({
    operation,
    input,
    clinicId,
    actor: normalizeActor(actor),
    initiator: initiator ? normalizeActor(initiator, "initiator") : null,
    reviewer: reviewer ? normalizeActor(reviewer, "reviewer") : null,
  });
}

// ---- #21 closed migration provenance vocabulary (retained-history import) ----
// Imported legacy events are ordinary versioned envelopes plus ONE closed `provenance` block. They are
// built only by trusted migration code (lib/legacyClassification.js, store.importLegacyAuditBatch); the
// public appendAuditEvent boundary refuses `provenance` and every server-assigned field.
export const LEGACY_SOURCE_KINDS = Object.freeze(["canonical_revision", "retained_change_log", "change_log", "activity_export"]);
export const LEGACY_IDENTITY = Object.freeze(["recorded", "unknown", "unverified"]);
export const LEGACY_REJECTION_CODES = Object.freeze([
  "malformed_json", "truncated_tail", "line_too_large", "not_object", "missing_row_id", "invalid_row_id", "unsupported_class",
  "invalid_timestamp", "after_cutoff", "invalid_action", "invalid_outcome", "unsupported_record_id", "clinic_mismatch",
  "invalid_identity", "id_collision", "event_id_collision", "unverified_event_reference", "foreign_versioned_event", "unsupported_tool",
]);
export const LEGACY_DUPLICATE_CODES = Object.freeze(["in_run_duplicate", "previously_imported", "already_captured"]);
export const LEGACY_UNCERTAINTY = Object.freeze([
  "ambiguous_identical_rows", "identity_unverified_rows", "no_sources", "reads_not_captured", "rejected_rows_present", "rotation_discarded_older_rows",
]);
export const LEGACY_GAP_REASONS = Object.freeze(["no_retained_source_before", "between_sources", "before_cutoff"]);
export const MAX_IMPORT_SOURCES = 64;
const SOURCE_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;
const ROW_REF_PATTERN = /^[RL][1-9][0-9]{0,9}$/;
const IMPORT_ROW_KEYS = ["kind", "batchId", "importedAt", "sourceKind", "sourceRef", "rowRef", "originalId", "originSource", "identity", "coverageCutoff"];
const IMPORT_RUN_KEYS = ["kind", "batchId", "importedAt", "coverageCutoff", "comprehensiveSince", "sources", "gaps", "uncertainty", "rejections", "duplicates"];
const RUN_SOURCE_COUNTS = ["rowCount", "acceptedCount", "rejectedCount", "duplicateCount"];

const badProvenance = () => invalid("Invalid import provenance");
// Canonical UTC instants only (what toISOString() writes); calendar overflow is refused.
export function isCanonicalInstant(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
const instant = (value, { nullable = false } = {}) => {
  if (nullable && value === null) return null;
  if (!isCanonicalInstant(value)) badProvenance();
  return value;
};
const onlyKeys = (object, allowed, required = allowed) => {
  if (!plainObject(object)) badProvenance();
  for (const key of Object.keys(object)) if (!allowed.includes(key)) badProvenance();
  for (const key of required) if (!Object.hasOwn(object, key)) badProvenance();
};
const codeCounts = (object, vocabulary) => {
  if (!plainObject(object)) badProvenance();
  const result = {};
  for (const [code, count] of Object.entries(object)) {
    if (!vocabulary.includes(code) || !countValue(count) || count === 0) badProvenance();
    result[code] = count;
  }
  return result;
};

export function validateImportProvenance(provenance) {
  if (!plainObject(provenance)) badProvenance();
  if (provenance.kind === "legacy_import") {
    onlyKeys(provenance, IMPORT_ROW_KEYS, IMPORT_ROW_KEYS.filter((key) => key !== "originalId"));
    const p = provenance;
    if (!isToken(p.batchId) || !LEGACY_SOURCE_KINDS.includes(p.sourceKind) || typeof p.sourceRef !== "string" || !SOURCE_REF_PATTERN.test(p.sourceRef) ||
      typeof p.rowRef !== "string" || !ROW_REF_PATTERN.test(p.rowRef) || (p.originalId !== undefined && !isToken(p.originalId)) ||
      !METADATA_SOURCES.includes(p.originSource) || !LEGACY_IDENTITY.includes(p.identity)) badProvenance();
    return {
      kind: p.kind, batchId: p.batchId, importedAt: instant(p.importedAt), sourceKind: p.sourceKind, sourceRef: p.sourceRef, rowRef: p.rowRef,
      ...(p.originalId !== undefined ? { originalId: p.originalId } : {}), originSource: p.originSource, identity: p.identity,
      coverageCutoff: instant(p.coverageCutoff, { nullable: true }),
    };
  }
  if (provenance.kind === "legacy_import_run") {
    onlyKeys(provenance, IMPORT_RUN_KEYS);
    const p = provenance;
    if (!isToken(p.batchId) || !Array.isArray(p.sources) || p.sources.length > MAX_IMPORT_SOURCES ||
      !Array.isArray(p.gaps) || p.gaps.length > MAX_IMPORT_SOURCES + 2 || !Array.isArray(p.uncertainty)) badProvenance();
    const sources = p.sources.map((source) => {
      onlyKeys(source, ["sourceKind", "sourceRef", ...RUN_SOURCE_COUNTS, "first", "last"]);
      if (!LEGACY_SOURCE_KINDS.includes(source.sourceKind) || typeof source.sourceRef !== "string" || !SOURCE_REF_PATTERN.test(source.sourceRef) ||
        RUN_SOURCE_COUNTS.some((key) => !countValue(source[key]))) badProvenance();
      return { sourceKind: source.sourceKind, sourceRef: source.sourceRef, ...Object.fromEntries(RUN_SOURCE_COUNTS.map((key) => [key, source[key]])),
        first: instant(source.first, { nullable: true }), last: instant(source.last, { nullable: true }) };
    });
    const gaps = p.gaps.map((gap) => {
      onlyKeys(gap, ["from", "to", "reason"]);
      if (!LEGACY_GAP_REASONS.includes(gap.reason)) badProvenance();
      return { from: instant(gap.from, { nullable: true }), to: instant(gap.to, { nullable: true }), reason: gap.reason };
    });
    if (p.uncertainty.some((code) => !LEGACY_UNCERTAINTY.includes(code))) badProvenance();
    return {
      kind: p.kind, batchId: p.batchId, importedAt: instant(p.importedAt), coverageCutoff: instant(p.coverageCutoff, { nullable: true }),
      comprehensiveSince: instant(p.comprehensiveSince, { nullable: true }), sources, gaps, uncertainty: [...new Set(p.uncertainty)].sort(),
      rejections: codeCounts(p.rejections, LEGACY_REJECTION_CODES), duplicates: codeCounts(p.duplicates, LEGACY_DUPLICATE_CODES),
    };
  }
  return badProvenance();
}

const IMPORTED_EVENT_KEYS = new Set([
  "schemaVersion", "eventId", "timestamp", "clinicId", "actor", "action", "target", "outcome", "requestId", "causationId", "metadata", "provenance",
]);
// Builds (or re-validates) one imported envelope. The original source time is the event time; the
// import time lives only in provenance.importedAt. Never accepts before/after values or free text.
export function buildImportedAuditEvent(fields) {
  if (!plainObject(fields)) invalid("Invalid imported audit event");
  for (const key of Object.keys(fields)) if (!IMPORTED_EVENT_KEYS.has(key)) invalid("Invalid imported audit event");
  if (fields.schemaVersion !== undefined && fields.schemaVersion !== SCHEMA_VERSION) invalid("Invalid imported audit event");
  const { eventId, timestamp, clinicId, action, target, outcome = "success" } = fields;
  if (!isToken(eventId) || !isCanonicalInstant(timestamp)) invalid("Invalid imported audit event");
  if (typeof clinicId !== "string" || !CLINIC_PATTERN.test(clinicId)) invalid("Invalid imported audit event");
  if (typeof action !== "string" || !ACTION_PATTERN.test(action) || !OUTCOMES.includes(outcome)) invalid("Invalid imported audit event");
  const actor = normalizeActor(fields.actor);
  resolveEventClinic({ boundClinicId: clinicId, actor });
  const requestId = fields.requestId === undefined ? eventId : validateToken(fields.requestId, "requestId");
  const causationId = fields.causationId === undefined ? requestId : validateToken(fields.causationId, "causationId");
  return {
    schemaVersion: SCHEMA_VERSION, eventId, timestamp, clinicId, actor, action,
    ...(target !== undefined ? { target: validateTarget(target) } : {}),
    outcome, requestId, causationId, metadata: validateMetadata(fields.metadata), provenance: validateImportProvenance(fields.provenance),
  };
}
