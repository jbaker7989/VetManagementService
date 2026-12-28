// Durable HTTP audit for #16: every protected disclosure, authentication result,
// permission denial and staff review is committed through the datastore's
// appendAuditEvent BEFORE protected bytes leave the server. The createAudit
// stdout logger stays as a diagnostic side channel; it is never the evidence.
//
// Inputs are allowlisted here so callers cannot leak credentials, contact values,
// prompts or note/document bodies into searchable audit metadata.

export const MAX_SCOPE_IDS = 100;
export const AUDIT_UNAVAILABLE = Object.freeze({ error: "Service temporarily unavailable" });

const ACTION = /^[a-z][a-z0-9_.-]{0,63}$/;
const OUTCOMES = new Set(["success", "denied", "failure"]);
const ACTOR_TYPES = new Set(["staff", "integration", "system", "anonymous", "unknown"]);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;
const MAX_DEPTH = 3;
const MAX_ARRAY = 32;

// Metadata keys and the only value shape each may hold. Anything else is dropped.
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const pattern = (regex) => (value) => typeof value === "string" && regex.test(value) ? value : undefined;
const oneOf = (...values) => (value) => values.includes(value) ? value : undefined;
const names = (value) => {
  if (!Array.isArray(value)) return undefined;
  const kept = [...new Set(value.filter((item) => typeof item === "string" && FIELD_NAME.test(item)))].slice(0, MAX_ARRAY);
  return kept.length ? kept : undefined;
};
const METADATA = {
  route: pattern(/^\/[A-Za-z0-9/:_.-]{0,127}$/),
  method: oneOf("GET", "HEAD", "POST"),
  source: oneOf("http", "oidc", "chat", "intake", "ui", "upload-confirm"),
  reason: oneOf("host", "origin", "headers", "credential", "credential_expired", "scope", "session", "not_found", "invalid", "error", "callback",
    "invalid_request", "rate_limited", "permission_denied", "conflict", "provider_unavailable", "not_evaluated", "patient_deceased"),
  status: (value) => Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined,
  format: oneOf("csv", "json", "text"),
  decision: oneOf("approve", "reject"),
  fields: names,
  filter: names,
  required: names,
  totalCount: count, returnedCount: count, offset: count, nextOffset: count,
  recordCount: count, createdCount: count, updatedCount: count, rejectedCount: count,
  messageChars: count, contentChars: count,
};

// Nested objects are only kept under these container keys, recursively allowlisted.
const CONTAINERS = new Set(["page", "upload"]);

export function sanitizeMetadata(value, depth = 0) {
  if (!value || typeof value !== "object" || Array.isArray(value) || depth >= MAX_DEPTH) return {};
  const kept = {};
  for (const [key, raw] of Object.entries(value)) {
    if (Object.hasOwn(METADATA, key)) {
      const safe = METADATA[key](raw);
      if (safe !== undefined) kept[key] = safe;
    } else if (CONTAINERS.has(key)) {
      const nested = sanitizeMetadata(raw, depth + 1);
      if (Object.keys(nested).length) kept[key] = nested;
    }
  }
  return kept;
}

export function boundedScope(ids) {
  const unique = [...new Set((ids ?? []).filter((id) => typeof id === "string" && SAFE_ID.test(id)))];
  return { recordIds: unique.slice(0, MAX_SCOPE_IDS), count: unique.length, truncated: unique.length > MAX_SCOPE_IDS };
}

const badRequest = (message) => Object.assign(new Error(message), { status: 400, expose: true });

// One page of a collection, never more rows than one durable scope can list.
export function pageOf(items, { offset } = {}) {
  let start = 0;
  if (offset !== undefined) {
    if (typeof offset !== "string" || !/^(0|[1-9][0-9]{0,6})$/.test(offset)) throw badRequest("offset must be a non-negative integer");
    start = Number(offset);
  }
  const page = items.slice(start, start + MAX_SCOPE_IDS);
  const next = start + page.length;
  return { items: page, total: items.length, offset: start, nextOffset: next < items.length ? next : null };
}

function trustedActor(actor) {
  if (!actor || typeof actor !== "object" || !ACTOR_TYPES.has(actor.type)) throw new Error("Audit events need a trusted actor");
  const safe = (value) => typeof value === "string" && SAFE_ID.test(value) ? value : null;
  return { type: actor.type, id: safe(actor.id), clinicId: safe(actor.clinicId), role: safe(actor.role) };
}

export function buildAuditInput({ action, outcome, actor, target, scope, requestId, causationId, runId, metadata } = {}) {
  if (typeof action !== "string" || !ACTION.test(action)) throw new Error("Invalid audit action");
  if (!OUTCOMES.has(outcome)) throw new Error("Invalid audit outcome");
  const trusted = trustedActor(actor);
  const input = { action, outcome, actor: trusted, clinicId: trusted.clinicId };
  if (target && typeof target.type === "string" && ACTION.test(target.type)) {
    input.target = { type: target.type, ...(typeof target.id === "string" && SAFE_ID.test(target.id) ? { id: target.id } : {}) };
  }
  if (scope) {
    const bounded = boundedScope(scope.recordIds);
    input.scope = { recordIds: bounded.recordIds, count: count(scope.count) ?? bounded.count, truncated: scope.truncated === true || bounded.truncated };
  }
  if (typeof requestId === "string" && UUID.test(requestId)) input.requestId = requestId;
  if (typeof causationId === "string" && SAFE_ID.test(causationId)) input.causationId = causationId;
  // #17: a decision joins its proposal's workflow run (server-derived from the approval gate, never the request).
  if (typeof runId === "string" && SAFE_ID.test(runId)) input.runId = runId;
  const safeMetadata = sanitizeMetadata(metadata);
  if (Object.keys(safeMetadata).length) input.metadata = safeMetadata;
  return input;
}

// record() resolves to the committed event or null; it never rejects, so callers can
// await it on every path (denials included) without unhandled rejections.
export function createHttpAudit({
  dataStore, diagnostics, beforeAppend = async () => {}, logError = (line) => console.error(line),
} = {}) {
  async function record(event) {
    let input;
    try {
      input = buildAuditInput(event);
    } catch {
      logError(`audit: rejected invalid HTTP audit event (${typeof event?.action === "string" && ACTION.test(event.action) ? event.action : "unknown"})`);
      return null;
    }
    try {
      if (typeof dataStore?.appendAuditEvent !== "function") throw new Error("unavailable");
      await beforeAppend();
      const committed = await dataStore.appendAuditEvent(input);
      if (!committed || typeof committed !== "object") throw new Error("not committed");
      diagnostics?.activity?.({ action: input.action, outcome: input.outcome, actor: event.actor, source: event.metadata?.source ?? "http", ...(input.target?.id ? { recordId: input.target.id } : {}) });
      return committed;
    } catch {
      // Storage errors can carry paths or SQL; keep private logs to safe identifiers.
      logError(`audit: durable append failed for ${input.action}${input.requestId ? ` request ${input.requestId}` : ""}`);
      return null;
    }
  }

  // Every covered denial is its own durable event: nothing is sampled, suppressed or
  // aggregated in memory. Resource use is bounded per request (one allowlisted,
  // size-bounded append, awaited before the refusal is sent, so a flooding client is
  // paced by the datastore's finite busy timeout). If the append fails the request is
  // still refused and a safe diagnostic line is logged.
  async function recordDenial(event) {
    const committed = await record(event);
    if (!committed) {
      diagnostics?.activity?.({ action: typeof event?.action === "string" ? event.action : "unknown", outcome: "denied", actor: event?.actor, source: event?.metadata?.source ?? "http" });
    }
    return committed;
  }

  return { record, recordDenial };
}

// Every route the server registers, with its authentication boundary, the denials
// that can stop it, and the durable audit actions it produces. test/http-audit-unit
// fails if a registered route is missing. kind "disclosure" routes commit their
// actual returned scope before sending protected bytes.
// request_rejected is recorded as reason:status using #15's closed reason vocabulary:
// invalid:400 (malformed JSON, bad query/body), invalid_request:415 (media type),
// invalid_request:413 (too large), session:403 (SESSION_UNAVAILABLE), rate_limited:429, not_found:404.
const API_DENIALS = ["request_guard", "machine_authentication", "api_access", "clinic_storage_unavailable", "request_rejected"];
const GET_REJECTIONS = ["invalid:400"];
const POST_REJECTIONS = ["invalid:400", "invalid_request:415", "invalid_request:413"];
export const ROUTE_INVENTORY = Object.freeze([
  { method: "GET", path: "/api/catalog-flags", auth: "api", permissions: ["chat"], kind: "disclosure", audit: ["catalog_flags_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS, "permission_denied:403"] },
  { method: "POST", path: "/api/catalog-flags/:id/acknowledge", auth: "api", permissions: ["chat"], kind: "mutation", audit: ["catalog.flag_acknowledged"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "permission_denied:403", "not_found:404", "conflict:409"] },
  { method: "POST", path: "/api/integrations/proposals", auth: "api", permissions: ["propose"], kind: "mutation", audit: ["workflow.proposal"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "permission_denied:403", "rate_limited:429"] },
  { method: "GET", path: "/api/integrations/proposals/:id", auth: "api", permissions: ["propose"], kind: "disclosure", audit: ["integration_proposal_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS, "permission_denied:403", "not_found:404"] },
  { method: "GET", path: "/api/admin/rx-recommendation", auth: "api", permissions: [], kind: "none", audit: ["rx.enablement"], denials: [...API_DENIALS, "rx.enablement"], rejections: [...GET_REJECTIONS, "permission_denied:403"] },
  { method: "PUT", path: "/api/admin/rx-recommendation", auth: "api", permissions: [], kind: "mutation", audit: ["rx.enablement"], denials: [...API_DENIALS, "rx.enablement"], rejections: [...POST_REJECTIONS, "permission_denied:403", "conflict:409"] },
  { method: "GET", path: "/api/agents", auth: "api", permissions: [], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: GET_REJECTIONS },
  // #185 HA-09 (K3): provider availability for the unavailable banner (value-free; reasons for admins only).
  { method: "GET", path: "/api/agents/status", auth: "api", permissions: [], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: GET_REJECTIONS },
  { method: "PUT", path: "/api/agents/:id", auth: "api", permissions: [], kind: "mutation", audit: ["agent.switch"], denials: [...API_DENIALS, "agent.switch"], rejections: POST_REJECTIONS },
  { method: "GET", path: "/api/visits/:id/agent-runs", auth: "api", permissions: [], kind: "disclosure", audit: ["agent_runs_read"], denials: API_DENIALS, rejections: GET_REJECTIONS },
  { method: "POST", path: "/api/visits/:id/agent-runs", auth: "api", permissions: [], kind: "mutation", audit: ["agent.job_requested"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "rate_limited:429", "not_found:404", "permission_denied:409"] },
  { method: "GET", path: "/api/fee-schedule", auth: "api", permissions: [], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: GET_REJECTIONS },
  { method: "GET", path: "/livez", auth: "probe", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/health", auth: "probe", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/readyz", auth: "probe", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/auth/login", auth: "oidc", permissions: [], kind: "auth", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/auth/callback", auth: "oidc", permissions: [], kind: "auth", audit: ["staff_login", "oidc_callback"], denials: ["request_guard", "oidc_callback"] },
  { method: "GET", path: "/", auth: "oidc", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard", "staff_redirect"] },
  { method: "POST", path: "/api/logout", auth: "api", permissions: [], kind: "auth", audit: ["staff_logout"], denials: API_DENIALS, rejections: [...POST_REJECTIONS] },
  { method: "GET", path: "/api/config", auth: "api", permissions: [], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: ["invalid:400"] },
  { method: "GET", path: "/api/me", auth: "api", permissions: ["propose"], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: ["invalid:400"] },
  { method: "POST", path: "/api/session", auth: "api", permissions: ["chat", "upload"], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: [...POST_REJECTIONS] },
  { method: "GET", path: "/api/patients", auth: "api", permissions: ["read"], kind: "disclosure", audit: ["patient_list_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS] },
  { method: "GET", path: "/api/patients/:id/contact", auth: "api", permissions: ["contact"], kind: "disclosure", audit: ["patient_contact_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS, "not_found:404"] },
  { method: "GET", path: "/api/visits", auth: "api", permissions: ["read"], kind: "disclosure", audit: ["visit_list_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS] },
  { method: "GET", path: "/api/veterinarians", auth: "api", permissions: ["read"], kind: "disclosure", audit: ["veterinarian_list_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS] },
  // #138 roster administration (clinic admins only; the roster store audits each change in its own transaction).
  { method: "GET", path: "/api/admin/veterinarians", auth: "api", permissions: [], kind: "disclosure", audit: ["clinic.veterinarian.list_read"], denials: [...API_DENIALS, "clinic.veterinarian.admin"], rejections: [...GET_REJECTIONS, "permission_denied:403"] },
  { method: "POST", path: "/api/admin/veterinarians", auth: "api", permissions: [], kind: "mutation", audit: ["store_transaction", "clinic.veterinarian.created"], denials: [...API_DENIALS, "clinic.veterinarian.admin"], rejections: [...POST_REJECTIONS, "permission_denied:403", "conflict:409"] },
  { method: "POST", path: "/api/admin/veterinarians/:id", auth: "api", permissions: [], kind: "mutation", audit: ["store_transaction", "clinic.veterinarian.updated", "clinic.veterinarian.deactivated", "clinic.veterinarian.reactivated"], denials: [...API_DENIALS, "clinic.veterinarian.admin"], rejections: [...POST_REJECTIONS, "permission_denied:403", "not_found:404", "conflict:409"] },
  { method: "DELETE", path: "/api/admin/veterinarians/:id", auth: "api", permissions: [], kind: "none", audit: ["clinic.veterinarian.admin"], denials: [...API_DENIALS, "clinic.veterinarian.admin"], rejections: [...POST_REJECTIONS, "invalid_request:405"] },
  { method: "POST", path: "/api/visits/:id/prescriptions/:index/correction", auth: "api", permissions: [], kind: "mutation", audit: ["store_transaction", "prescription.voided", "prescription.amended"], denials: [...API_DENIALS, "prescription.correction"], rejections: [...POST_REJECTIONS, "permission_denied:403", "not_found:404", "conflict:409", "invalid_request:422"] },
  { method: "POST", path: "/api/patients/:id/confirm-weight", auth: "api", permissions: [], kind: "mutation", audit: ["store_transaction", "patient.weight_confirmed"], denials: [...API_DENIALS, "patient.weight_confirmed"], rejections: [...POST_REJECTIONS, "permission_denied:403", "not_found:404"] },
  { method: "POST", path: "/api/patients/:id/assign-veterinarian", auth: "api", permissions: ["assignment"], kind: "mutation", audit: ["store_transaction", "visit_assignment"], denials: API_DENIALS, rejections: [...POST_REJECTIONS] },
  { method: "POST", path: "/api/visits/:id/rx-consultations", auth: "api", permissions: ["chat"], kind: "disclosure", audit: ["rx_consultation", "rx_consultation_result"], denials: [...API_DENIALS, "rx_consultation"], rejections: [...POST_REJECTIONS, "session:403", "permission_denied:403", "permission_denied:409", "not_found:404", "rate_limited:429"] },
  { method: "GET", path: "/api/rx/status", auth: "api", permissions: [], kind: "none", audit: ["request_guard"], denials: API_DENIALS, rejections: [...GET_REJECTIONS] },
  { method: "GET", path: "/api/visits/:id/rx-context", auth: "api", permissions: [], kind: "disclosure", audit: ["rx_context_read"], denials: [...API_DENIALS, "rx_context_read"], rejections: [...GET_REJECTIONS, "permission_denied:403", "not_found:404"] },
  { method: "POST", path: "/api/visits/:id/rx-proposals", auth: "api", permissions: [], kind: "mutation", audit: ["rx_proposal", "workflow.proposal"], denials: [...API_DENIALS, "rx_proposal"], rejections: [...POST_REJECTIONS, "session:403", "permission_denied:403", "not_found:404"] },
  { method: "POST", path: "/api/chat", auth: "api", permissions: ["chat"], kind: "disclosure", audit: ["agent_turn"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "session:403", "rate_limited:429"] },
  { method: "GET", path: "/api/actions", auth: "api", permissions: [], kind: "disclosure", audit: ["approval_queue_read"], denials: API_DENIALS, rejections: [...GET_REJECTIONS, "session:403"] },
  { method: "POST", path: "/api/actions/:id/approve", auth: "api", permissions: [], kind: "review", audit: ["approval_approve", "store_transaction", "approval_apply"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "session:403", "conflict:409"] },
  { method: "POST", path: "/api/actions/:id/reject", auth: "api", permissions: [], kind: "review", audit: ["approval_reject", "approval_apply"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "session:403"] },
  { method: "POST", path: "/api/upload", auth: "api", permissions: ["upload"], kind: "disclosure", audit: ["intake_preview", "agent_turn"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "session:403", "rate_limited:429"] },
  // #19: tenant audit history. Staff admin or machine audit-read / audit-export only; the read/export event
  // (event IDs, counts, filter names) commits before any byte; over-limit exports are refused whole (413).
  { method: "GET", path: "/api/audit/history", auth: "api", permissions: ["audit-read"], kind: "disclosure", audit: ["audit_history_read"], denials: [...API_DENIALS, "audit_history_read"], rejections: [...GET_REJECTIONS] },
  { method: "GET", path: "/api/audit/agent-messages", auth: "api", permissions: ["audit-read"], kind: "disclosure", audit: ["agent_messages_read"], denials: [...API_DENIALS, "agent_messages_read"], rejections: [...GET_REJECTIONS] },
  { method: "GET", path: "/api/audit/agent-conversations", auth: "api", permissions: ["audit-read"], kind: "disclosure", audit: ["agent_messages_read"], denials: [...API_DENIALS, "agent_messages_read"], rejections: [...GET_REJECTIONS] },
  { method: "GET", path: "/api/audit/export", auth: "api", permissions: ["audit-export"], kind: "disclosure", audit: ["audit_history_export"], denials: [...API_DENIALS, "audit_history_export"], rejections: [...GET_REJECTIONS, "invalid_request:413"] },
  // #51 MA-09: controlled-substance log CSV. Staff clinic admin only (no machine clients); the export event commits before any byte.
  { method: "GET", path: "/api/controlled-substances/export", auth: "api", permissions: [], kind: "disclosure", audit: ["controlled_substance.export"], denials: [...API_DENIALS, "controlled_substance.export"], rejections: [...GET_REJECTIONS, "invalid_request:413"] },
  { method: "ANY", path: "/api/*", auth: "api", permissions: [], kind: "none", audit: ["request_rejected"], denials: API_DENIALS, rejections: ["not_found:404"] },
  { method: "POST", path: "/api/upload/confirm", auth: "api", permissions: ["upload"], kind: "mutation", audit: ["store_transaction"], denials: API_DENIALS, rejections: [...POST_REJECTIONS, "session:403", "not_found:404"] },
]);
