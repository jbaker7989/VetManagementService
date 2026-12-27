// #196 CLN-01: void or amend a saved prescription. Pure rules here; lib/store.js correctPrescription commits them.
//
// - The request names the original entry (visit, position and the name and prescribedAt the client saw) and gives a
//   nonblank reason. An amendment carries a complete replacement entry that goes through the normal prescription path.
// - Sign-off (#48 rule): only the original prescriber, by stable identity. New entries carry the roster id and linked
//   staff id set at save time (lib/prescriptions.js); a display name alone never identifies a prescriber. Older entries
//   (saved before #196) are correctable only when the protected revision that added them names a staff reviewer, that
//   reviewer is the signer, and exactly one active roster vet is both linked to that staff id and still holds the
//   entry's prescriber name. Anything else is refused as unverifiable (409), never guessed.
// - Controlled entries get a correction row in the existing hash-chained log, with entry_id "<kind>:<original entry_id>"
//   (no schema change; lib/controlledSubstances.js hashes and verifies it like any other row).
import { z } from "zod";
import { visitFields } from "./schema.js";
import { quantityPairProblem, LOCAL_APPROVER } from "./controlledSubstances.js";
import { rosterName } from "./prescriptions.js";
import { localApprovalAllowed } from "./prescriberGate.js";
import { prescriptionStates } from "./prescriptionHistory.js";

export { prescriptionStates, currentMedications, historyLines, orphanCorrections } from "./prescriptionHistory.js";

export const CORRECTION_KINDS = Object.freeze(["void", "amend"]);
export const CORRECTION_ACTIONS = Object.freeze({ void: "prescription.voided", amend: "prescription.amended" });
// HTTP refusals and failures of the correction route (server.js) use this action.
export const CORRECTION_HTTP_ACTION = "prescription.correction";
export const MAX_REASON_CHARS = 500;
const IDEMPOTENCY_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PrescriptionCorrectionError extends Error {
  constructor(message, { status, code, reason }) {
    super(message);
    this.name = "PrescriptionCorrectionError";
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.expose = true;
  }
}
const invalid = (message) => new PrescriptionCorrectionError(message, { status: 400, code: "CORRECTION_INVALID", reason: "invalid_request" });
const forbidden = (message, reason) => new PrescriptionCorrectionError(message, { status: 403, code: "CORRECTION_FORBIDDEN", reason });
const unverified = (message, reason) => new PrescriptionCorrectionError(message, { status: 409, code: "CORRECTION_IDENTITY_UNVERIFIED", reason });
const conflict = (message, code) => new PrescriptionCorrectionError(message, { status: 409, code, reason: "conflict" });

// --- request ---------------------------------------------------------------------------------------------------
// The replacement is a medication entry exactly as a new one is proposed, minus the prescriber (always the original's)
// and with no server-set field: unknown keys are refused rather than silently dropped.
const replacementSchema = visitFields.medications.unwrap().element.omit({ prescribedBy: true }).strict();
const expectedSchema = z.object({ name: z.string().min(1).max(200), prescribedAt: z.string().min(1).max(40) }).strict();
const stripControl = (text) => text.replace(/[\u0000-\u001f\u007f]/g, "");

export function parseCorrectionRequest(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw invalid("Send a correction object");
  const unknown = Object.keys(body).filter((key) => !["kind", "reason", "expected", "replacement", "idempotencyKey"].includes(key));
  if (unknown.length) throw invalid("Unknown correction field");
  const { kind, reason, expected, replacement, idempotencyKey } = body;
  if (!CORRECTION_KINDS.includes(kind)) throw invalid('kind must be "void" or "amend"');
  const text = typeof reason === "string" ? stripControl(reason).trim() : "";
  if (!text || text.length > MAX_REASON_CHARS) throw invalid(`Give a reason of 1 to ${MAX_REASON_CHARS} characters`);
  const target = expectedSchema.safeParse(expected);
  if (!target.success) throw invalid("expected must give the entry's name and prescribedAt as shown");
  if (typeof idempotencyKey !== "string" || !IDEMPOTENCY_KEY.test(idempotencyKey)) throw invalid("idempotencyKey must be a UUID");
  let parsed = null;
  if (kind === "void") {
    if (replacement !== undefined) throw invalid("A void has no replacement");
  } else {
    const result = replacementSchema.safeParse(replacement);
    if (!result.success || quantityPairProblem(result.data)) throw invalid("An amendment needs a complete replacement medication entry (the prescriber is always the original's)");
    parsed = result.data;
  }
  return { kind, reason: text, expected: target.data, replacement: parsed, idempotencyKey };
}

// --- target ----------------------------------------------------------------------------------------------------
export function correctionTarget(visit, index, expected) {
  const medications = Array.isArray(visit?.medications) ? visit.medications : [];
  if (!Number.isSafeInteger(index) || index < 0 || index >= medications.length) {
    throw new PrescriptionCorrectionError("No prescription at that position on this visit", { status: 404, code: "CORRECTION_NOT_FOUND", reason: "not_found" });
  }
  const entry = medications[index];
  const saved = entry !== null && typeof entry === "object" && typeof entry.prescribedAt === "string" && entry.prescribedAt.length > 0;
  if (!saved || entry.name !== expected?.name || entry.prescribedAt !== expected?.prescribedAt) {
    throw conflict("The visit changed since you opened it, or this entry is not a saved prescription record; reload the visit. Nothing was changed.", "CORRECTION_STALE");
  }
  const state = prescriptionStates(visit)[index];
  if (state.state !== "current") {
    throw conflict(`This prescription is already ${state.state}; correct its replacement instead. Nothing was changed.`, "CORRECTION_ALREADY_CORRECTED");
  }
  return entry;
}

// --- sign-off --------------------------------------------------------------------------------------------------
// vets: the ACTIVE roster (consumer shape { id, name, staffId? }), read in the commit transaction. evidence: for an
// entry without prescriberId, { reviewerStaffId } from the change revision that added it (or null).
export function correctionSignOff({ entry, vets, actor, env, runner = process.env, evidence = null }) {
  if (!Array.isArray(vets)) {
    throw new PrescriptionCorrectionError("The veterinarian roster is unavailable; try again. Nothing was changed.", { status: 503, code: "CORRECTION_ROSTER_UNAVAILABLE", reason: "unavailable" });
  }
  const local = localApprovalAllowed(env, runner);
  let vet;
  let staffId;
  if (typeof entry?.prescriberId === "string" && entry.prescriberId) {
    vet = vets.find((candidate) => candidate.id === entry.prescriberId);
    if (!vet) throw forbidden("The original prescriber is not an active veterinarian on the clinic roster, so this prescription cannot be signed off", "prescriber_inactive");
    staffId = entry.prescriberStaffId ?? null;
    if (!local && (!staffId || vet.staffId !== staffId)) {
      throw unverified("The original prescriber's staff account has changed since this prescription was saved, so the sign-off cannot be verified. Nothing was changed.", "identity_mismatch");
    }
  } else {
    if (!entry?.prescribedBy || (!local && !evidence?.reviewerStaffId)) {
      throw unverified("This older prescription has no attributable prescriber evidence, so it cannot be corrected here. Nothing was changed.", "identity_missing");
    }
    const named = vets.filter((candidate) => rosterName(entry.prescribedBy, [candidate.name]));
    if (local) {
      if (named.length !== 1) throw unverified("The original prescriber cannot be identified on the roster. Nothing was changed.", "identity_mismatch");
      vet = named[0];
    } else {
      const linked = vets.filter((candidate) => candidate.staffId === evidence.reviewerStaffId);
      if (named.length !== 1 || linked.length !== 1 || named[0] !== linked[0]) {
        throw unverified("This older prescription's prescriber cannot be matched to one roster veterinarian, so it cannot be corrected here. Nothing was changed.", "identity_mismatch");
      }
      vet = named[0];
      staffId = evidence.reviewerStaffId;
    }
  }
  if (local) return { prescribedBy: vet.name, prescriberId: vet.id, approvedBy: actor?.type === "staff" ? actor.id : LOCAL_APPROVER };
  const signed = Boolean(env?.VET_CLINIC_ID) && actor?.type === "staff" && actor.role === "veterinarian" &&
    actor.clinicId === env.VET_CLINIC_ID && actor.id === staffId;
  if (!signed) throw forbidden(`Only ${vet.name}, the original prescriber, can void or amend this prescription`, "not_original_prescriber");
  return { prescribedBy: vet.name, prescriberId: vet.id, approvedBy: actor.id };
}

// The change revision that first put the entry at `index` on the visit names its staff reviewer (the approval gate's
// prescriber sign-off, #48). Revisions are { kind, entry: { recordId, before, after, reviewer } } in seq order (one page).
// Returns { reviewerStaffId }, null (found, but not attributable to one staff reviewer) or undefined (not in this page).
export function saveEvidence(revisions, visitId, index, entry) {
  for (const { kind, entry: revision } of revisions) {
    if (kind !== "change" || revision?.recordId !== visitId) continue;
    const before = Array.isArray(revision.before?.medications) ? revision.before.medications.length : 0;
    const added = revision.after?.medications?.[index];
    if (before > index || !added) continue;
    if (added.name !== entry.name || added.prescribedAt !== entry.prescribedAt || added.prescribedBy !== entry.prescribedBy) return null;
    return revision.reviewer?.type === "staff" && typeof revision.reviewer.id === "string" ? { reviewerStaffId: revision.reviewer.id } : null;
  }
  return undefined; // not in these revisions (the caller reads the next page)
}

// --- controlled-substance log ------------------------------------------------------------------------------------
export const correctionLogEntryId = (kind, originalEntryId) => `${kind}:${originalEntryId}`;
export function parseCorrectionEntryId(entryId) {
  const match = typeof entryId === "string" ? /^(void|amend):(.+)$/.exec(entryId) : null;
  return match ? { kind: match[1], correctsEntryId: match[2] } : null;
}

// rows: log rows for the visit's prescribing time, in seq order. The k-th non-correction row with the entry's visit,
// prescribed_at and drug name belongs to the k-th such entry (they are written in entry order in one transaction).
export function findOriginalLogRow(rows, visit, index) {
  const medications = Array.isArray(visit?.medications) ? visit.medications : [];
  const entry = medications[index];
  if (!entry?.deaSchedule) return null;
  const same = (other) => other?.name === entry.name && other?.prescribedAt === entry.prescribedAt && other?.deaSchedule === entry.deaSchedule;
  const k = medications.slice(0, index).filter(same).length;
  const candidates = rows.filter((row) => row.visit_id === visit.id && row.prescribed_at === entry.prescribedAt && row.drug_name === entry.name &&
    !parseCorrectionEntryId(row.entry_id));
  return candidates[k] ?? null;
}

export function controlledCorrectionRow({ original, kind, approvedBy, eventId, correctedAt }) {
  return {
    entry_id: correctionLogEntryId(kind, original.entry_id), visit_id: original.visit_id, patient_id: original.patient_id,
    drug_name: original.drug_name, fda_reference: original.fda_reference ?? null, schedule: original.schedule, quantity: original.quantity,
    units: original.units, prescribed_by: original.prescribed_by, dea_registration: original.dea_registration, prescribed_at: correctedAt,
    approved_by: approvedBy, event_id: eventId,
  };
}

// Map original entry_id -> "voided" | "superseded" from the correction rows among `rows`.
export function controlledLogStatus(rows) {
  const status = new Map();
  for (const row of rows) {
    const correction = parseCorrectionEntryId(row.entry_id);
    if (correction) status.set(correction.correctsEntryId, correction.kind === "amend" ? "superseded" : "voided");
  }
  return status;
}
