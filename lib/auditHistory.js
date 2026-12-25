// Tenant-scoped audit history search and export (#19).
//
// GET /api/audit/history  — filtered, deterministic sequence pagination over one snapshot, oldest first by
//                           default or newest first with order=desc (#37).
// GET /api/audit/export   — a complete JSON/CSV export of one sequence window, or a refusal.
//
// Authority: staff admins of the bound clinic, or registered machine clients holding the explicit
// audit-read / audit-export scope. Ordinary read, other staff roles and local anonymous use are denied.
// Tenant: always the authenticated actor's clinic. Query, headers and cursors never select it.
// Snapshot: the first page fixes an upper watermark (the last committed sequence before this request's
// own audit event); every later page of that pagination stops there, so self-audit cannot extend it.
// Order (#37): asc (default, unchanged for existing callers) walks up from sequence 1 to the watermark;
// desc walks down from the watermark (inclusive) to sequence 1. Sequence, never timestamp, decides order,
// so equal or skewed clocks cannot reorder, duplicate or drop events. Export is always ascending.
// Cursors: v2 cursors bind the order, clinic and filters; legacy v1 (#19) cursors resume ascending only.
// Bounds: <= 1000 events per datastore read, <= 10000 events scanned per request, <= 100 events per
// page, <= 1000 events per export. A page that runs out of scan budget returns a progress cursor even
// with no matches; an export that cannot finish its window within the bounds is refused whole.
// Evidence: every read/export is durably recorded (event IDs, counts, filter NAMES) before any byte.

import crypto from "node:crypto";
import { ACTION_PATTERN, METADATA_PARTICIPANTS, METADATA_MESSAGE_KINDS, OUTCOMES, SCHEMA_VERSION, isToken, normalizeActor, stableStringify, validateImportProvenance, validateMetadata } from "./auditEvents.js";

export const AUDIT_READ_SCOPE = "audit-read";
export const AUDIT_EXPORT_SCOPE = "audit-export";
export const LIMITS = Object.freeze({
  defaultPage: 50, maxPage: 100, chunk: 1000, maxScan: 10000, maxExport: 1000, maxCursorChars: 512,
});
const LEGACY_CURSOR_VERSION = 1;
const CURSOR_VERSION = 2;
export const ORDERS = Object.freeze(["asc", "desc"]);
const CLINIC = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const INTEGER = /^(0|[1-9][0-9]{0,15})$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?Z$/;
const FILTER_KEYS = ["from", "to", "action", "recordId", "actorId", "outcome"];
const HISTORY_KEYS = new Set([...FILTER_KEYS, "limit", "cursor", "order"]);
const EXPORT_KEYS = new Set([...FILTER_KEYS, "format", "afterSequence", "throughSequence"]);

export class HistoryRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "HistoryRequestError";
    this.status = status;
    this.expose = true;
  }
}
const invalid = (message) => { throw new HistoryRequestError(message); };

function parseTime(value, name) {
  const match = ISO_TIME.exec(value);
  const time = match ? Date.parse(value) : NaN;
  // Reject calendar overflow (2026-02-30 would otherwise roll into March).
  if (!match || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) {
    invalid(`${name} must be an ISO 8601 UTC time such as 2026-01-01T00:00:00Z`);
  }
  return new Date(time).toISOString();
}

function readQuery(query, allowed) {
  const values = {};
  for (const key of Object.keys(query ?? {})) {
    if (!allowed.has(key)) invalid("Unsupported query parameter; the clinic always comes from your sign-in");
    const value = query[key];
    if (typeof value !== "string" || value === "") invalid("Each query parameter must be given once with a value");
    values[key] = value;
  }
  return values;
}

function parseFilters(values) {
  const filters = {};
  if (values.from !== undefined) filters.from = parseTime(values.from, "from");
  if (values.to !== undefined) filters.to = parseTime(values.to, "to");
  if (filters.from && filters.to && filters.from > filters.to) invalid("from must not be after to");
  if (values.action !== undefined) {
    if (!ACTION_PATTERN.test(values.action)) invalid("action must be an audit action name");
    filters.action = values.action;
  }
  for (const key of ["recordId", "actorId"]) {
    if (values[key] === undefined) continue;
    if (!isToken(values[key])) invalid(`${key} must be an identifier`);
    filters[key] = values[key];
  }
  if (values.outcome !== undefined) {
    if (!OUTCOMES.includes(values.outcome)) invalid("outcome must be success, denied or failure");
    filters.outcome = values.outcome;
  }
  return filters;
}

const integer = (value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) => {
  if (!INTEGER.test(value) || Number(value) < min || Number(value) > max) invalid(`${name} must be an integer from ${min} to ${max}`);
  return Number(value);
};

export function parseHistoryQuery(query) {
  const values = readQuery(query, HISTORY_KEYS);
  const filters = parseFilters(values);
  const limit = values.limit === undefined ? LIMITS.defaultPage : integer(values.limit, "limit", { min: 1, max: LIMITS.maxPage });
  if (values.cursor !== undefined && values.cursor.length > LIMITS.maxCursorChars) invalid("cursor is not valid for this search");
  if (values.order !== undefined && !ORDERS.includes(values.order)) invalid("order must be asc or desc");
  return { filters, limit, cursor: values.cursor ?? null, order: values.order ?? "asc" };
}

const AGENT_FILTERS = ['patientId', 'visitId', 'agent', 'kind', 'from', 'to', 'conversationId'];
export function parseAgentQuery(query, conversations = false) {
  const values = readQuery(query, new Set([...AGENT_FILTERS, 'limit', conversations ? 'cursor' : 'afterSeq']));
  const filters = {};
  for (const key of ['patientId', 'visitId', 'conversationId']) {
    if (values[key] !== undefined) {
      if (!isToken(values[key])) invalid(`${key} must be an identifier`);
      filters[key] = values[key];
    }
  }
  for (const [key, allowed] of [['agent', METADATA_PARTICIPANTS], ['kind', METADATA_MESSAGE_KINDS]]) {
    if (values[key] !== undefined) {
      if (!allowed.includes(values[key])) invalid(`Invalid ${key}`);
      filters[key] = values[key];
    }
  }
  for (const key of ['from', 'to']) if (values[key] !== undefined) filters[key] = parseTime(values[key], key);
  if (filters.from && filters.to && (filters.from > filters.to || Date.parse(filters.to) - Date.parse(filters.from) > 366 * 86400000)) invalid('Date range must be ordered and at most 366 days');
  const limit = values.limit === undefined ? 100 : integer(values.limit, 'limit', { min: 1, max: 500 });
  if (values.cursor !== undefined && values.cursor.length > 512) invalid('Invalid conversation cursor');
  return { filters, limit, afterSeq: values.afterSeq === undefined ? 0 : integer(values.afterSeq, 'afterSeq'), cursor: values.cursor ?? null };
}

function conversationCursor(raw, clinicId, filters) {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error();
    const cursor = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (Object.keys(cursor).sort().join(',') !== 'conversationId,fingerprint,startedAt' || cursor.fingerprint !== filterFingerprint(clinicId, filters, 'conversations') || !isToken(cursor.conversationId)) throw new Error();
    parseTime(cursor.startedAt, 'cursor date');
    return { conversationId: cursor.conversationId, startedAt: cursor.startedAt };
  } catch { invalid('Invalid conversation cursor; start again without a cursor'); }
}

export function parseExportQuery(query) {
  const values = readQuery(query, EXPORT_KEYS);
  const filters = parseFilters(values);
  const format = values.format ?? "json";
  if (!["json", "csv"].includes(format)) invalid("format must be json or csv");
  const afterSequence = values.afterSequence === undefined ? 0 : integer(values.afterSequence, "afterSequence");
  const throughSequence = values.throughSequence === undefined ? null : integer(values.throughSequence, "throughSequence");
  if (throughSequence !== null && throughSequence < afterSequence) invalid("throughSequence must not be before afterSequence");
  return { filters, format, afterSequence, throughSequence };
}

// Without an order: the legacy (#19, v1) fingerprint, unchanged. With an order: the v2 fingerprint, which
// also binds the direction so a cursor can never resume a search in the other order.
export function filterFingerprint(clinicId, filters, order) {
  const canonical = order === undefined ? { clinicId, filters } : { clinicId, filters, order };
  return crypto.createHash("sha256").update(stableStringify(canonical)).digest("base64url").slice(0, 32);
}

// A cursor is resumable position data. It is validated against the caller's own clinic, the current
// filters, the requested order and the stored history; it never carries or grants identity or permission.
// position: asc — the last sequence examined (resume strictly above it); desc — the highest sequence NOT yet
// examined (resume at or below it; 0 means nothing remains). Both satisfy 0 <= position <= watermark.
export function encodeCursor({ position, watermark, fingerprint, clinicId, order }) {
  const data = order === undefined
    ? { v: LEGACY_CURSOR_VERSION, p: position, w: watermark, f: fingerprint, c: clinicId }
    : { v: CURSOR_VERSION, o: order, p: position, w: watermark, f: fingerprint, c: clinicId };
  return Buffer.from(JSON.stringify(data)).toString("base64url");
}

export function decodeCursor(raw, { clinicId, fingerprint, legacyFingerprint, order = "asc", lastSequence }) {
  const refuse = () => invalid("cursor is not valid for this search; start again without a cursor");
  if (typeof raw !== "string" || raw.length > LIMITS.maxCursorChars || !/^[A-Za-z0-9_-]+$/.test(raw)) refuse();
  let data;
  try { data = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); } catch { refuse(); }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.c !== clinicId) refuse();
  const keys = Object.keys(data).sort().join(",");
  if (data.v === CURSOR_VERSION) {
    if (keys !== "c,f,o,p,v,w" || !ORDERS.includes(data.o) || data.o !== order || data.f !== fingerprint) refuse();
  } else if (data.v === LEGACY_CURSOR_VERSION) {
    // Legacy cursors were only ever ascending; they are never reinterpreted as descending.
    if (keys !== "c,f,p,v,w" || order !== "asc" || data.f !== (legacyFingerprint ?? fingerprint)) refuse();
  } else refuse();
  const { p: position, w: watermark } = data;
  if (!Number.isSafeInteger(position) || !Number.isSafeInteger(watermark) || position < 0 || position > watermark ||
    !Number.isSafeInteger(lastSequence) || watermark > lastSequence) refuse();
  return { position, watermark };
}

// Tenant audit permission: an admin of the bound clinic, or a registered machine holding the exact scope.
export function auditPermission({ actor, machineClient } = {}, kind) {
  if (!actor || typeof actor.clinicId !== "string" || !CLINIC.test(actor.clinicId)) return false;
  if (actor.type === "staff") return actor.role === "admin" && !machineClient;
  if (actor.type === "integration") {
    const scope = kind === "export" ? AUDIT_EXPORT_SCOPE : kind === "read" ? AUDIT_READ_SCOPE : null;
    return Boolean(scope && machineClient?.permissions instanceof Set && machineClient.permissions.has(scope) && machineClient.id === actor.id);
  }
  return false;
}

const principals = (event) => [event.actor, event.initiator, event.reviewer].filter((p) => p && typeof p === "object");

// Events on this bound volume without any clinic (written before binding) are this clinic's
// unbound legacy history and are marked as such. Events of any other clinic never match.
export function matchesFilters(event, filters, clinicId) {
  if (!event || typeof event !== "object") return false;
  if (event.clinicId !== clinicId && event.clinicId !== null && event.clinicId !== undefined) return false;
  if (filters.action !== undefined && event.action !== filters.action) return false;
  if (filters.outcome !== undefined && event.outcome !== filters.outcome) return false;
  if (filters.from !== undefined || filters.to !== undefined) {
    const time = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    if (!Number.isFinite(time)) return false;
    if (filters.from !== undefined && time < Date.parse(filters.from)) return false;
    if (filters.to !== undefined && time > Date.parse(filters.to)) return false;
  }
  if (filters.recordId !== undefined && event.target?.id !== filters.recordId &&
    !(Array.isArray(event.scope?.recordIds) && event.scope.recordIds.includes(filters.recordId))) return false;
  if (filters.actorId !== undefined && !principals(event).some((p) => p.id === filters.actorId)) return false;
  return true;
}

// Ascending: reads at most maxScan events after afterSequence, never past watermark, in bounded chunks.
// Stops at the maxMatches-th match. position is the last sequence examined; complete means the
// whole window up to the watermark has been examined.
// Descending (order "desc"): the same bounds, newest first, starting at or below throughSequence (itself at
// or below the watermark). position is the highest sequence not yet examined; complete means it reached 0.
export async function scanHistory({
  listAuditEvents, afterSequence, throughSequence, watermark, filters, clinicId, maxMatches, maxScan = LIMITS.maxScan, chunk = LIMITS.chunk, order = "asc",
}) {
  if (order === "desc") return scanDescending({ listAuditEvents, throughSequence: throughSequence ?? watermark, watermark, filters, clinicId, maxMatches, maxScan, chunk });
  const events = [];
  let position = afterSequence;
  let scanned = 0;
  let exhausted = position >= watermark;
  while (!exhausted && scanned < maxScan && events.length < maxMatches) {
    const want = Math.min(chunk, maxScan - scanned);
    const rows = await listAuditEvents({ afterSequence: position, limit: want, ...(filters.action ? { action: filters.action } : {}) });
    if (!Array.isArray(rows)) throw new Error("Audit history unavailable");
    let consumed = 0;
    for (const row of rows) {
      const sequence = Number(row?.sequence);
      if (!Number.isSafeInteger(sequence) || sequence <= position) throw new Error("Audit history order is invalid");
      if (sequence > watermark) { exhausted = true; break; }
      position = sequence;
      scanned += 1;
      consumed += 1;
      if (matchesFilters(row, filters, clinicId)) events.push(row);
      if (events.length >= maxMatches || scanned >= maxScan) break;
    }
    // A fully consumed short read means nothing more exists (with or without the action push-down).
    // A read cut short by the page limit or scan budget is not the end of history.
    if (consumed === rows.length && rows.length < want) exhausted = true;
  }
  if (exhausted) position = Math.max(position, watermark);
  return { events, scanned, position, complete: position >= watermark };
}

async function scanDescending({ listAuditEvents, throughSequence, watermark, filters, clinicId, maxMatches, maxScan, chunk }) {
  if (!Number.isSafeInteger(throughSequence) || throughSequence < 0 || throughSequence > watermark) throw new Error("Audit history order is invalid");
  const events = [];
  let position = throughSequence; // highest sequence not yet examined; every read asks at or below it
  let scanned = 0;
  while (position > 0 && scanned < maxScan && events.length < maxMatches) {
    const want = Math.min(chunk, maxScan - scanned);
    const rows = await listAuditEvents({ order: "desc", throughSequence: position, limit: want, ...(filters.action ? { action: filters.action } : {}) });
    if (!Array.isArray(rows)) throw new Error("Audit history unavailable");
    let consumed = 0;
    for (const row of rows) {
      const sequence = row?.sequence;
      // Strictly decreasing and inside the requested bound; anything else is an integrity failure.
      if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > position) throw new Error("Audit history order is invalid");
      position = sequence - 1; // sequence >= 1, so this never leaves the safe range
      scanned += 1;
      consumed += 1;
      if (matchesFilters(row, filters, clinicId)) events.push(row);
      if (events.length >= maxMatches || scanned >= maxScan) break;
    }
    // A fully consumed short read means nothing more exists below (with or without the action push-down).
    if (consumed === rows.length && rows.length < want) position = 0;
  }
  return { events, scanned, position, complete: position === 0 };
}

const UNKNOWN_EXECUTOR = Object.freeze({ attribution: "unknown", type: "unknown", id: null, role: null });
function principal(value, { absent }) {
  if (value === undefined || value === null) return absent;
  try {
    const actor = normalizeActor(value);
    if (actor.type === "unknown") return { ...UNKNOWN_EXECUTOR };
    return { attribution: "recorded", type: actor.type, id: actor.id, role: actor.role };
  } catch {
    return { ...UNKNOWN_EXECUTOR };
  }
}
const token = (value) => (isToken(value) ? value : null);

// #21 imported legacy history: the closed provenance block is re-validated on every read. A recorded
// legacy actor is shown as legacy_recorded (kept from cutover-verified evidence, not a live sign-in).
// An invalid block discloses nothing from it and never yields an attributed actor.
function importedView(event) {
  if (event?.provenance === undefined) return null;
  let block;
  try { block = validateImportProvenance(event.provenance); } catch { return { invalid: true }; }
  let executor = principal(event.actor, { absent: { ...UNKNOWN_EXECUTOR } });
  if (block.kind === "legacy_import") {
    executor = block.identity === "recorded" && executor.attribution === "recorded" ? { ...executor, attribution: "legacy_recorded" } : { ...UNKNOWN_EXECUTOR };
  }
  return { block, executor };
}

// The disclosed view of one event: identifiers, closed-vocabulary codes and counts only.
// protectedRevisionRef and any unrecognized (legacy) field are never copied.
export function projectEvent(event, clinicId) {
  const versioned = event?.schemaVersion === SCHEMA_VERSION;
  let metadata = {};
  let metadataOmitted = false;
  try { metadata = validateMetadata(event?.metadata ?? {}); } catch { metadataOmitted = true; }
  const target = event?.target && typeof event.target === "object" && typeof event.target.type === "string" && ACTION_PATTERN.test(event.target.type)
    ? { type: event.target.type, id: token(event.target.id) } : null;
  const scope = event?.scope && Array.isArray(event.scope.recordIds)
    ? {
      recordIds: event.scope.recordIds.filter(isToken).slice(0, 100),
      count: Number.isSafeInteger(event.scope.count) ? event.scope.count : null,
      truncated: event.scope.truncated === true,
    } : null;
  const imported = versioned ? importedView(event) : null;
  return {
    sequence: Number(event?.sequence),
    eventId: token(event?.eventId),
    timestamp: typeof event?.timestamp === "string" && Number.isFinite(Date.parse(event.timestamp)) ? new Date(event.timestamp).toISOString() : null,
    action: typeof event?.action === "string" && ACTION_PATTERN.test(event.action) ? event.action : "unknown",
    outcome: OUTCOMES.includes(event?.outcome) ? event.outcome : "unknown",
    clinicId: event?.clinicId === clinicId ? clinicId : null,
    clinicProvenance: event?.clinicId === clinicId ? "bound" : "unbound_legacy",
    provenance: imported?.invalid ? "legacy_import_invalid" : imported ? "legacy_import" : versioned ? "versioned" : "legacy",
    schemaVersion: versioned ? SCHEMA_VERSION : null,
    executor: imported?.invalid ? { ...UNKNOWN_EXECUTOR } : imported ? imported.executor
      : versioned ? principal(event.actor, { absent: { ...UNKNOWN_EXECUTOR } }) : { ...UNKNOWN_EXECUTOR },
    initiator: versioned ? principal(event.initiator, { absent: { attribution: "not_recorded" } }) : { attribution: "not_recorded" },
    reviewer: versioned ? principal(event.reviewer, { absent: { attribution: "not_recorded" } }) : { attribution: "not_recorded" },
    target,
    scope,
    requestId: token(event?.requestId),
    causationId: token(event?.causationId),
    runId: token(event?.runId),
    metadata,
    ...(metadataOmitted ? { metadataOmitted: true } : {}),
    ...(imported ? { import: imported.invalid ? null : imported.block } : {}),
  };
}

// Every cell is quoted; a cell that a spreadsheet could evaluate as a formula is prefixed with '.
const FORMULA_START = /^[\s]*[=+\-@＝＋－＠]|^[\t\r\n]/;
export function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const CSV_COLUMNS = [
  ["sequence", (e) => e.sequence], ["eventId", (e) => e.eventId], ["timestamp", (e) => e.timestamp],
  ["action", (e) => e.action], ["outcome", (e) => e.outcome], ["clinicId", (e) => e.clinicId],
  ["clinicProvenance", (e) => e.clinicProvenance], ["provenance", (e) => e.provenance],
  ...["executor", "initiator", "reviewer"].flatMap((role) => [
    [`${role}Attribution`, (e) => e[role].attribution], [`${role}Type`, (e) => e[role].type], [`${role}Id`, (e) => e[role].id], [`${role}Role`, (e) => e[role].role],
  ]),
  ["targetType", (e) => e.target?.type], ["targetId", (e) => e.target?.id],
  ["scopeCount", (e) => e.scope?.count], ["scopeTruncated", (e) => e.scope ? e.scope.truncated : null], ["scopeRecordIds", (e) => e.scope?.recordIds.join(" ")],
  ["requestId", (e) => e.requestId], ["causationId", (e) => e.causationId], ["runId", (e) => e.runId],
  ["metadata", (e) => (Object.keys(e.metadata).length ? JSON.stringify(e.metadata) : "")], ["metadataOmitted", (e) => (e.metadataOmitted ? "true" : "")],
  ["import", (e) => (e.import ? JSON.stringify(e.import) : "")],
];
export function toCsv(projected) {
  const lines = [CSV_COLUMNS.map(([name]) => csvCell(name)).join(",")];
  for (const event of projected) lines.push(CSV_COLUMNS.map(([, read]) => csvCell(read(event))).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

// Registers the two routes on the authenticated /api router. Every dependency is the server's own
// trusted helper: get (machine scope gate), record/recordDenial (durable audit), eventFor (trusted
// actor + request ID), rejectRequest (recorded refusal) and unavailable (generic 503).
export function registerAuditHistoryRoutes({ get, dataStore, record, recordDenial, eventFor, rejectRequest, unavailable }) {
  const action = { read: "audit_history_read", export: "audit_history_export", messages: "agent_messages_read" };
  const PERMISSION_REQUIRED = { error: "Audit permission required" };

  const authorize = async (res, kind) => {
    const actor = res.locals.actor;
    if (auditPermission({ actor, machineClient: res.locals.machineClient }, kind === "messages" ? "read" : kind)) return actor.clinicId;
    await recordDenial(eventFor(res, { action: action[kind], outcome: "denied", target: { type: "audit_event" }, metadata: { reason: "scope", status: 403 } }));
    res.set("Cache-Control", "no-store").status(403).json(PERMISSION_REQUIRED);
    return null;
  };
  // The current committed history end. A failed health read is an audit outage.
  const lastSequence = async () => {
    if (typeof dataStore.getAuditHealth !== "function" || typeof dataStore.listAuditEvents !== "function") return null;
    const health = await dataStore.getAuditHealth();
    return health?.status === "ok" && Number.isSafeInteger(health.lastSequence) && health.lastSequence >= 0 ? health.lastSequence : null;
  };
  const listAuditEvents = (options) => dataStore.listAuditEvents(options);
  const filterNames = (filters) => Object.keys(filters);
  const recordAccess = (res, kind, events, { metadata }) => {
    const ids = events.map((event) => event.eventId);
    return record(eventFor(res, {
      action: action[kind], outcome: "success", target: { type: "audit_event" },
      scope: { recordIds: ids.slice(0, 100), count: ids.length, truncated: ids.length > 100 },
      metadata,
    }));
  };
  const failed = async (res, kind) => {
    await record(eventFor(res, { action: action[kind], outcome: "failure", target: { type: "audit_event" }, metadata: { reason: "error" } }));
    return unavailable(res);
  };

  // Both views disclose permanent messages to the same audited administrator boundary.
  const agentView = (conversations) => async (req, res) => {
    const clinicId = await authorize(res, "messages");
    if (!clinicId) return undefined;
    let query; let before;
    try {
      query = parseAgentQuery(req.query, conversations);
      if (query.cursor) before = conversationCursor(query.cursor, clinicId, query.filters);
    } catch (error) { return rejectRequest(res, 400, { error: error.message }, "invalid"); }
    let body;
    try {
      const { filters, limit, afterSeq } = query;
      const rows = conversations
        ? await dataStore.listAgentConversations({ filters, before, limit: limit + 1 })
        : await dataStore.listAgentMessages({ filters, afterSeq, limit });
      const items = rows.slice(0, limit);
      const chain = await dataStore.verifyAgentMessages();
      if (!chain.ok) await dataStore.alertAgentMessageChain(chain);
      const last = items.at(-1);
      const nextCursor = conversations && rows.length > limit ? Buffer.from(JSON.stringify({
        startedAt: last.startedAt, conversationId: last.conversationId, fingerprint: filterFingerprint(clinicId, filters, 'conversations'),
      })).toString('base64url') : null;
      body = { items, chain, page: { returned: items.length, ...(conversations ? { nextCursor } : { nextAfterSeq: last?.seq ?? afterSeq }) } };
    } catch { return failed(res, "messages"); }
    const ids = body.items.map((item) => conversations ? item.conversationId : item.messageId);
    const committed = await record(eventFor(res, {
      action: action.messages, outcome: "success", target: { type: "agent_message" },
      scope: { recordIds: ids.slice(0, 100), count: ids.length, truncated: ids.length > 100 },
      metadata: { filter: Object.keys(query.filters), returnedCount: ids.length },
    }));
    if (!committed) return unavailable(res);
    return res.set("Cache-Control", "no-store").json(body);
  };
  get("/audit/agent-messages", [AUDIT_READ_SCOPE], agentView(false));
  get("/audit/agent-conversations", [AUDIT_READ_SCOPE], agentView(true));

  get("/audit/history", [AUDIT_READ_SCOPE], async (req, res) => {
    const clinicId = await authorize(res, "read");
    if (!clinicId) return undefined;
    let query;
    try { query = parseHistoryQuery(req.query); } catch (error) { return rejectRequest(res, 400, { error: error.message }, "invalid"); }
    let page;
    try {
      const last = await lastSequence();
      if (last === null) return unavailable(res);
      const { order } = query;
      const fingerprint = filterFingerprint(clinicId, query.filters, order);
      // A first page starts at the bottom (asc) or at the frozen watermark itself (desc).
      let start = { position: order === "desc" ? last : 0, watermark: last };
      if (query.cursor) {
        try {
          start = decodeCursor(query.cursor, { clinicId, fingerprint, legacyFingerprint: filterFingerprint(clinicId, query.filters), order, lastSequence: last });
        } catch (error) {
          return rejectRequest(res, 400, { error: error.message }, "invalid");
        }
      }
      const scan = await scanHistory({
        listAuditEvents, order, afterSequence: start.position, throughSequence: start.position, watermark: start.watermark,
        filters: query.filters, clinicId, maxMatches: query.limit,
      });
      const nextCursor = scan.complete ? null : encodeCursor({ position: scan.position, watermark: start.watermark, fingerprint, clinicId, order });
      const bounds = order === "desc"
        ? { startThroughSequence: start.position, remainingThroughSequence: scan.position }
        : { startAfterSequence: start.position, scannedThroughSequence: scan.position };
      page = {
        items: scan.events.map((event) => projectEvent(event, clinicId)),
        page: {
          order, limit: query.limit, returned: scan.events.length, scannedCount: scan.scanned, ...bounds,
          upperWatermark: start.watermark, complete: scan.complete, nextCursor,
        },
      };
    } catch {
      return failed(res, "read");
    }
    const committed = await recordAccess(res, "read", page.items, {
      metadata: {
        // A descending read names "order" so its offset/nextOffset (inclusive upper bounds) read correctly.
        filter: query.order === "desc" ? [...filterNames(query.filters), "order"] : filterNames(query.filters), returnedCount: page.items.length,
        page: query.order === "desc"
          ? { offset: page.page.startThroughSequence, nextOffset: page.page.remainingThroughSequence, totalCount: page.page.upperWatermark, recordCount: page.page.scannedCount }
          : { offset: page.page.startAfterSequence, nextOffset: page.page.scannedThroughSequence, totalCount: page.page.upperWatermark, recordCount: page.page.scannedCount },
      },
    });
    if (!committed) return unavailable(res);
    return res.json({ clinicId, ...page });
  });

  get("/audit/export", [AUDIT_EXPORT_SCOPE], async (req, res) => {
    const clinicId = await authorize(res, "export");
    if (!clinicId) return undefined;
    let query;
    try { query = parseExportQuery(req.query); } catch (error) { return rejectRequest(res, 400, { error: error.message }, "invalid"); }
    let scan;
    let through;
    try {
      const last = await lastSequence();
      if (last === null) return unavailable(res);
      through = query.throughSequence ?? last;
      if (through > last) return rejectRequest(res, 400, { error: "throughSequence is beyond the stored audit history" }, "invalid");
      scan = await scanHistory({
        listAuditEvents, afterSequence: Math.min(query.afterSequence, through), watermark: through, filters: query.filters, clinicId, maxMatches: LIMITS.maxExport + 1,
      });
    } catch {
      return failed(res, "export");
    }
    if (!scan.complete || scan.events.length > LIMITS.maxExport) {
      return rejectRequest(res, 413, {
        error: `An export may scan at most ${LIMITS.maxScan} events and contain at most ${LIMITS.maxExport}; narrow the filters or the afterSequence/throughSequence window`,
      }, "invalid_request");
    }
    const events = scan.events.map((event) => projectEvent(event, clinicId));
    const after = Math.min(query.afterSequence, through);
    const body = query.format === "csv" ? toCsv(events) : JSON.stringify({
      clinicId, window: { afterSequence: after, throughSequence: through }, filters: query.filters,
      complete: true, count: events.length, scannedCount: scan.scanned, events,
    });
    const committed = await recordAccess(res, "export", events, {
      metadata: {
        format: query.format, filter: filterNames(query.filters), returnedCount: events.length,
        page: { offset: after, nextOffset: through, totalCount: through, recordCount: scan.scanned },
      },
    });
    if (!committed) return unavailable(res);
    res.set({
      "Content-Type": query.format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-export-${clinicId}-${after}-${through}.${query.format}"`,
      "X-Content-Type-Options": "nosniff",
    });
    return res.send(body);
  });
}
