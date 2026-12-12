// #18 archive projection: the ONLY shape of an audit event that may leave the clinic authority.
// Fields are copied by explicit allowlist and re-validated with the same closed vocabularies as capture
// (lib/auditEvents.js). Protected revisions, their reference, record values, contacts, prompts and note
// bodies are never copied; an unexpected value makes the event unarchivable instead of being forwarded.
//
// Clinic attribution: the manifest names the BOUND volume clinic. Each record states clinicProvenance:
//   "bound"          the event itself carries the bound clinic id;
//   "unbound_legacy" the event was committed before the volume was bound (e.g. the #25 guard creates the
//                    authority, and its storage.migrate event, before bindClinic) and has clinicId null.
// A null clinic is kept null (no attribution is invented); any different non-null clinic is refused.
// #21 imported events keep their closed, re-validated `provenance` block (source refs, rows, import time).
import crypto from "node:crypto";
import {
  SCHEMA_VERSION, ACTION_PATTERN, OUTCOMES, isToken, normalizeActor, validateMetadata, validateScope, validateTarget, stableStringify,
  validateImportProvenance,
} from "../auditEvents.js";
import { archiveError } from "./errors.js";

export const RECORD_FIELDS = Object.freeze([
  "schemaVersion", "eventId", "sequence", "timestamp", "clinicId", "actor", "action", "target", "scope", "outcome",
  "requestId", "causationId", "runId", "initiator", "reviewer", "metadata", "hasProtectedRevision", "clinicProvenance", "provenance",
]);
export const CLINIC_PROVENANCE = Object.freeze(["bound", "unbound_legacy"]);

export const canonicalJson = (value) => stableStringify(value);
export const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export function projectEvent(event, { clinicId }) {
  const invalid = () => archiveError("ARCHIVE_EVENT_INVALID");
  if (!event || typeof event !== "object") throw invalid();
  if (event.clinicId !== clinicId && event.clinicId !== null) throw archiveError("ARCHIVE_CLINIC_MISMATCH");
  const clinicProvenance = event.clinicId === null ? "unbound_legacy" : "bound";
  try {
    if (event.schemaVersion !== SCHEMA_VERSION) throw invalid();
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) throw invalid();
    if (!isToken(event.eventId) || !isToken(event.requestId) || !isToken(event.causationId)) throw invalid();
    if (typeof event.timestamp !== "string" || !ISO.test(event.timestamp)) throw invalid();
    if (typeof event.action !== "string" || !ACTION_PATTERN.test(event.action) || !OUTCOMES.includes(event.outcome)) throw invalid();
    if (event.runId !== undefined && !isToken(event.runId)) throw invalid();
    const record = {
      schemaVersion: event.schemaVersion,
      eventId: event.eventId,
      sequence: event.sequence,
      timestamp: event.timestamp,
      clinicId: event.clinicId,
      clinicProvenance,
      actor: { ...normalizeActor(event.actor) },
      action: event.action,
      ...(event.target !== undefined ? { target: validateTarget(event.target) } : {}),
      ...(event.scope !== undefined ? { scope: validateScope(event.scope) } : {}),
      outcome: event.outcome,
      requestId: event.requestId,
      causationId: event.causationId,
      ...(event.runId !== undefined ? { runId: event.runId } : {}),
      ...(event.initiator !== undefined ? { initiator: { ...normalizeActor(event.initiator, "initiator") } } : {}),
      ...(event.reviewer !== undefined ? { reviewer: { ...normalizeActor(event.reviewer, "reviewer") } } : {}),
      metadata: validateMetadata(event.metadata),
      hasProtectedRevision: event.protectedRevisionRef !== undefined && event.protectedRevisionRef !== null,
      ...(event.provenance !== undefined ? { provenance: validateImportProvenance(event.provenance) } : {}),
    };
    for (const role of ["actor", "initiator", "reviewer"]) {
      if (record[role]?.clinicId && record[role].clinicId !== clinicId) throw archiveError("ARCHIVE_CLINIC_MISMATCH");
    }
    return record;
  } catch (error) {
    if (error?.code === "ARCHIVE_CLINIC_MISMATCH") throw error;
    throw invalid();
  }
}
