// #21 retained-history classification (pure; no I/O).
//
// Minimal classification approved by the parent issue: allowlisted metadata and provenance only,
// ORIGINAL timestamps, explicit unknown for missing identity, no raw before/after values, and closed
// rejection codes so accepted + rejected + duplicate always reconcile to the source row count.
//
// Row identity (stable across file names, copies and overlapping exports):
//   change rows    change:<original change id>   (payload hash guards against an id collision)
//   activity rows  activity:<content sha256>:<occurrence of that hash within its source>
// Imported event ID: legacy-<first 32 hex of sha256("legacy-row-v1|" + rowKey)>.
// Identity: never inferred from IP, session, channel or file name. A recorded actor is kept only for
// rows whose source the #15 cutover verified (identityEvidence); other claims become unknown.

import crypto from "node:crypto";
import {
  ACTION_PATTERN, METADATA_SOURCES, METADATA_TOOLS, OUTCOMES, UNKNOWN_ACTOR, buildImportedAuditEvent, changedFieldNames,
  isCanonicalInstant, isToken, normalizeActor, stableStringify,
} from "./auditEvents.js";

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const CHANGE_TYPES = Object.freeze(["patient", "visit"]);
const ACTIVITY_CLASSES = Object.freeze(["api_activity", "system_activity", "tool_call"]);
const CHANGE_SOURCE_KINDS = Object.freeze(["canonical_revision", "retained_change_log", "change_log"]);
const ISO_INPUT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const payloadHash = (entry) => sha256(stableStringify(entry));
export const activityContentHash = (entry) => sha256(`activity-v1|${stableStringify(entry)}`);
export const importEventId = (rowKey) => `legacy-${sha256(`legacy-row-v1|${rowKey}`).slice(0, 32)}`;

const reject = (code) => ({ status: "rejected", code });

// The source's own time, normalized to a canonical instant. Missing, unparseable, overflowing or
// post-cutoff times are rejected: an import never substitutes "now".
export function originalTime(value, cutoff, now = Date.now()) {
  if (typeof value !== "string" || !ISO_INPUT.test(value)) return { code: "invalid_timestamp" };
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) return { code: "invalid_timestamp" };
  const iso = new Date(time).toISOString();
  if ((cutoff && iso > cutoff) || time > now) return { code: "after_cutoff" };
  return { time: iso };
}

function changeIdentity(actor, ctx) {
  if (actor === undefined || actor === null) return { actor: UNKNOWN_ACTOR, identity: "unknown" };
  let normalized;
  try { normalized = normalizeActor(actor); } catch { return { code: "invalid_identity" }; }
  if (normalized.clinicId !== null && normalized.clinicId !== ctx.clinicId) return { code: "clinic_mismatch" };
  if (normalized.type === "unknown") return { actor: UNKNOWN_ACTOR, identity: "unknown" };
  if (!ctx.identityEvidence) return { actor: UNKNOWN_ACTOR, identity: "unverified" };
  const { scopes: _scopes, ...kept } = normalized;
  return { actor: kept, identity: "recorded" };
}

const originSource = (value) => (METADATA_SOURCES.includes(value) ? value : "unknown");
const provenance = (ctx, extra) => ({
  kind: "legacy_import", batchId: ctx.batchId, importedAt: ctx.importedAt, sourceKind: ctx.sourceKind, sourceRef: ctx.sourceRef,
  rowRef: ctx.rowRef, ...extra, coverageCutoff: ctx.cutoff ?? null,
});

// A versioned row that already exists in this authority is already-captured evidence; one that does
// not is another authority's event and cannot be verified as this clinic's history.
function versionedReference(eventId, ctx) {
  return typeof eventId === "string" && ctx.knownEventIds?.has(eventId) ? { status: "duplicate", code: "already_captured" } : null;
}

export function classifyChangeRow(entry, ctx) {
  if (!plainObject(entry)) return reject("not_object");
  if (entry.eventId !== undefined) return versionedReference(entry.eventId, ctx) ?? reject("unverified_event_reference");
  if (entry.id === undefined || entry.id === null || entry.id === "") return reject("missing_row_id");
  if (!isToken(entry.id)) return reject("invalid_row_id");
  if (!CHANGE_TYPES.includes(entry.type)) return reject("unsupported_class");
  if (!isToken(entry.recordId)) return reject("unsupported_record_id");
  const time = originalTime(entry.at, ctx.cutoff);
  if (time.code) return reject(time.code);
  const who = changeIdentity(entry.actor, ctx);
  if (who.code) return reject(who.code);
  const action = `${entry.type}.${entry.revertOf !== undefined ? "revert" : entry.before ? "update" : "create"}`;
  const fields = changedFieldNames(plainObject(entry.before) ? entry.before : null, plainObject(entry.after) ? entry.after : null)
    .filter((name) => !["updatedAt", "createdAt"].includes(name));
  const rowKey = `change:${entry.id}`;
  const event = buildImportedAuditEvent({
    eventId: importEventId(rowKey), timestamp: time.time, clinicId: ctx.clinicId, actor: who.actor, action,
    target: { type: entry.type, id: entry.recordId }, outcome: "success",
    metadata: { fields, fieldCount: fields.length, source: "migration" },
    provenance: provenance(ctx, { originalId: entry.id, originSource: originSource(entry.source), identity: who.identity }),
  });
  return { status: "candidate", rowKey, payloadHash: payloadHash(entry), event, time: time.time, unverified: who.identity === "unverified", ambiguous: false };
}

// Pre-#15 stdout activity lines ({ ts, level, event, ... }) or versioned export rows.
export function classifyActivityRow(entry, ctx) {
  if (!plainObject(entry)) return reject("not_object");
  if (entry.schemaVersion !== undefined) return versionedReference(entry.eventId, ctx) ?? reject("foreign_versioned_event");
  if (!ACTIVITY_CLASSES.includes(entry.event)) return reject("unsupported_class");
  const time = originalTime(entry.ts, ctx.cutoff);
  if (time.code) return reject(time.code);
  let action;
  let outcome = "success";
  let target;
  const metadata = { source: "migration" };
  if (entry.event === "tool_call") {
    if (!METADATA_TOOLS.includes(entry.tool)) return reject("unsupported_tool");
    action = "legacy.tool_call";
    metadata.tool = entry.tool;
  } else {
    if (typeof entry.action !== "string" || !ACTION_PATTERN.test(entry.action)) return reject("invalid_action");
    if (!OUTCOMES.includes(entry.outcome)) return reject("invalid_outcome");
    action = entry.action;
    outcome = entry.outcome;
    if (entry.recordId !== undefined && entry.recordId !== null) {
      if (!isToken(entry.recordId)) return reject("unsupported_record_id");
      target = { type: "legacy_record", id: entry.recordId };
    }
  }
  // Activity logs are never cutover evidence: any recorded actor is an unverified claim.
  const identity = entry.actor === undefined || entry.actor === null ? "unknown" : "unverified";
  const occurrence = Number.isSafeInteger(ctx.occurrence) && ctx.occurrence >= 0 ? ctx.occurrence : 0;
  const rowKey = `activity:${activityContentHash(entry)}:${occurrence}`;
  const event = buildImportedAuditEvent({
    eventId: importEventId(rowKey), timestamp: time.time, clinicId: ctx.clinicId, actor: UNKNOWN_ACTOR, action,
    ...(target ? { target } : {}), outcome, metadata,
    provenance: provenance(ctx, { originSource: originSource(entry.source), identity }),
  });
  return { status: "candidate", rowKey, payloadHash: payloadHash(entry), event, time: time.time, unverified: identity === "unverified", ambiguous: occurrence > 0 };
}

// Coverage for one run: the cutoff (start of comprehensive versioned capture), the merged source
// intervals, the gaps around and between them, and closed uncertainty codes.
export function computeCoverage({ cutoff = null, sources = [] }) {
  const intervals = sources.filter((s) => isCanonicalInstant(s.first) && isCanonicalInstant(s.last))
    .map((s) => ({ first: s.first, last: s.last })).sort((a, b) => a.first.localeCompare(b.first));
  const merged = [];
  for (const interval of intervals) {
    const last = merged.at(-1);
    if (last && interval.first <= last.last) last.last = interval.last > last.last ? interval.last : last.last;
    else merged.push({ ...interval });
  }
  const gaps = [];
  if (!merged.length) gaps.push({ from: null, to: cutoff, reason: "no_retained_source_before" });
  else {
    gaps.push({ from: null, to: merged[0].first, reason: "no_retained_source_before" });
    for (let i = 1; i < merged.length; i += 1) gaps.push({ from: merged[i - 1].last, to: merged[i].first, reason: "between_sources" });
    if (cutoff && merged.at(-1).last < cutoff) gaps.push({ from: merged.at(-1).last, to: cutoff, reason: "before_cutoff" });
  }
  const uncertainty = new Set();
  if (!merged.length) uncertainty.add("no_sources");
  for (const s of sources) {
    if (s.ambiguousCount > 0) uncertainty.add("ambiguous_identical_rows");
    if (s.unverifiedCount > 0) uncertainty.add("identity_unverified_rows");
    if (s.rejectedCount > 0) uncertainty.add("rejected_rows_present");
    if (CHANGE_SOURCE_KINDS.includes(s.sourceKind) && s.rowCount > 0) {
      uncertainty.add("reads_not_captured"); // change logs recorded mutations only
      uncertainty.add("rotation_discarded_older_rows"); // legacy rotation kept only two files
    }
  }
  return {
    coverageCutoff: cutoff, comprehensiveSince: cutoff,
    sources: sources.map(({ sourceKind, sourceRef, rowCount, acceptedCount, rejectedCount, duplicateCount, first, last }) => ({
      sourceKind, sourceRef, rowCount, acceptedCount, rejectedCount, duplicateCount, first: first ?? null, last: last ?? null,
    })),
    gaps, uncertainty: [...uncertainty].sort(),
  };
}

export function reconcile({ total, accepted, rejected, duplicate }) {
  if (![total, accepted, rejected, duplicate].every((n) => Number.isSafeInteger(n) && n >= 0) || accepted + rejected + duplicate !== total) {
    throw new Error("Legacy import counts do not reconcile");
  }
  return { total, accepted, rejected, duplicate, balanced: true };
}
