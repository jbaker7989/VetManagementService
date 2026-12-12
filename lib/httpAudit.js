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
  reason: oneOf("host", "origin", "headers", "credential", "scope", "session", "not_found", "invalid", "error", "callback"),
  status: (value) => Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined,
  format: oneOf("csv", "json", "text"),
  decision: oneOf("approve", "reject"),
  fields: names,
  filter: names,
  required: names,
  totalCount: count, returnedCount: count, offset: count, nextOffset: count,
  recordCount: count, createdCount: count, updatedCount: count, rejectedCount: count,
  messageChars: count, contentChars: count, suppressedCount: count,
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

export function buildAuditInput({ action, outcome, actor, target, scope, requestId, causationId, metadata } = {}) {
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
  const safeMetadata = sanitizeMetadata(metadata);
  if (Object.keys(safeMetadata).length) input.metadata = safeMetadata;
  return input;
}

// record() resolves to the committed event or null; it never rejects, so callers can
// await it on every path (denials included) without unhandled rejections.
export function createHttpAudit({
  dataStore, diagnostics, beforeAppend = async () => {}, logError = (line) => console.error(line),
  denialLimit = 60, windowMs = 60 * 1000, now = Date.now,
} = {}) {
  const denials = new Map(); // action -> { windowStart, used, suppressed }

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

  // Denials come from unauthenticated traffic, so durable writes per action are
  // bounded per window; the next written denial carries how many were suppressed.
  async function recordDenial(event) {
    const key = typeof event?.action === "string" ? event.action : "unknown";
    let entry = denials.get(key);
    if (!entry || now() - entry.windowStart >= windowMs) {
      entry = { windowStart: now(), used: 0, suppressed: entry?.suppressed ?? 0 };
      denials.set(key, entry);
    }
    if (entry.used >= denialLimit) {
      entry.suppressed += 1;
      diagnostics?.activity?.({ action: key, outcome: "denied", actor: event.actor, source: event.metadata?.source ?? "http" });
      return null;
    }
    entry.used += 1;
    const suppressedCount = entry.suppressed;
    entry.suppressed = 0;
    const committed = await record({ ...event, metadata: { ...event.metadata, ...(suppressedCount ? { suppressedCount } : {}) } });
    if (!committed) {
      entry.suppressed += suppressedCount;
      diagnostics?.activity?.({ action: key, outcome: "denied", actor: event.actor, source: event.metadata?.source ?? "http" });
    }
    return committed;
  }

  return { record, recordDenial };
}

// Every route the server registers, with its authentication boundary, the denials
// that can stop it, and the durable audit actions it produces. test/http-audit-unit
// fails if a registered route is missing. kind "disclosure" routes commit their
// actual returned scope before sending protected bytes.
const API_DENIALS = ["request_guard", "machine_authentication", "api_access", "clinic_storage_unavailable"];
export const ROUTE_INVENTORY = Object.freeze([
  { method: "GET", path: "/livez", auth: "probe", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/health", auth: "probe", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/readyz", auth: "probe", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/auth/login", auth: "oidc", permissions: [], kind: "auth", audit: ["request_guard"], denials: ["request_guard"] },
  { method: "GET", path: "/auth/callback", auth: "oidc", permissions: [], kind: "auth", audit: ["staff_login", "oidc_callback"], denials: ["request_guard", "oidc_callback"] },
  { method: "GET", path: "/", auth: "oidc", permissions: [], kind: "none", audit: ["request_guard"], denials: ["request_guard", "staff_redirect"] },
  { method: "POST", path: "/api/logout", auth: "api", permissions: [], kind: "auth", audit: ["staff_logout"], denials: API_DENIALS },
  { method: "POST", path: "/api/session", auth: "api", permissions: ["chat", "upload"], kind: "none", audit: ["request_guard"], denials: API_DENIALS },
  { method: "GET", path: "/api/patients", auth: "api", permissions: ["read"], kind: "disclosure", audit: ["patient_list_read"], denials: API_DENIALS },
  { method: "GET", path: "/api/patients/:id/contact", auth: "api", permissions: ["contact"], kind: "disclosure", audit: ["patient_contact_read"], denials: API_DENIALS },
  { method: "GET", path: "/api/visits", auth: "api", permissions: ["read"], kind: "disclosure", audit: ["visit_list_read"], denials: API_DENIALS },
  { method: "GET", path: "/api/veterinarians", auth: "api", permissions: ["read"], kind: "disclosure", audit: ["veterinarian_list_read"], denials: API_DENIALS },
  { method: "POST", path: "/api/patients/:id/assign-veterinarian", auth: "api", permissions: ["assignment"], kind: "mutation", audit: ["visit_assignment"], denials: API_DENIALS },
  { method: "POST", path: "/api/chat", auth: "api", permissions: ["chat"], kind: "disclosure", audit: ["agent_turn"], denials: [...API_DENIALS, "rate_limit", "session"] },
  { method: "GET", path: "/api/actions", auth: "api", permissions: [], kind: "disclosure", audit: ["approval_queue_read"], denials: [...API_DENIALS, "session"] },
  { method: "POST", path: "/api/actions/:id/approve", auth: "api", permissions: [], kind: "review", audit: ["approval_approve"], denials: [...API_DENIALS, "session"] },
  { method: "POST", path: "/api/actions/:id/reject", auth: "api", permissions: [], kind: "review", audit: ["approval_reject"], denials: [...API_DENIALS, "session"] },
  { method: "POST", path: "/api/upload", auth: "api", permissions: ["upload"], kind: "disclosure", audit: ["intake_preview", "agent_turn"], denials: [...API_DENIALS, "rate_limit", "session"] },
  { method: "POST", path: "/api/upload/confirm", auth: "api", permissions: ["upload"], kind: "mutation", audit: ["intake_commit"], denials: [...API_DENIALS, "session"] },
]);
