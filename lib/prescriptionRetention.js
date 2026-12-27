// #53 MA-11 prescription retention guard for recovery (lib/store.js restoreState and revertChange, reached through
// lib/backups.js and scripts/restore.js). A saved prescription record is a medication entry with prescribedAt
// (lib/prescriptions.js sets it on save). A revert or snapshot restore must not silently remove or rewrite one:
// it is refused unless the operator passes --force-prescription with a 10 to 500 character reason. The forced
// path is audited as prescription.force_removed and the removed entries stay in protected revision history.
import { stableStringify } from "./auditEvents.js";

export const PRESCRIPTION_FORCE_ACTION = "prescription.force_removed";
export const PRESCRIPTION_FORCE_REVISION = "prescription_force";
export const FORCE_REASON_MIN = 10;
export const FORCE_REASON_MAX = 500;

export class PrescriptionRetentionError extends Error {
  constructor(message, code = "PRESCRIPTION_RETENTION") {
    super(message);
    this.name = "PrescriptionRetentionError";
    this.code = code;
    this.status = 409;
    this.expose = true;
  }
}

const saved = (entry) => entry !== null && typeof entry === "object" && typeof entry.prescribedAt === "string" && entry.prescribedAt.length > 0;

// Saved entries in `beforeVisits` with no deep-equal copy in the same visit of `afterVisits` (multiset match).
// #196: a correction record (visit.prescriptionCorrections) counts too: undoing a void or amendment would silently make
// the original current again. Those items have kind "correction", index null and the correction as `medication`.
// A null visit, or a visit missing from `afterVisits`, drops every saved entry it had.
// Returns [{ visitId, patientId, index, name, prescribedAt, medication }] in visit and entry order.
export function droppedPrescriptions(beforeVisits, afterVisits) {
  const after = new Map();
  for (const visit of afterVisits ?? []) if (visit && typeof visit.id === "string") after.set(visit.id, visit);
  const dropped = [];
  for (const visit of beforeVisits ?? []) {
    if (!visit || !Array.isArray(visit.medications)) continue;
    const remaining = new Map();
    for (const entry of after.get(visit.id)?.medications ?? []) {
      const key = stableStringify(entry);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    visit.medications.forEach((entry, index) => {
      if (!saved(entry)) return;
      const key = stableStringify(entry);
      if (remaining.get(key) > 0) { remaining.set(key, remaining.get(key) - 1); return; }
      dropped.push({ visitId: visit.id, patientId: visit.patientId ?? null, index, name: entry.name ?? null, prescribedAt: entry.prescribedAt, medication: entry });
    });
    const kept = new Map();
    for (const record of after.get(visit.id)?.prescriptionCorrections ?? []) {
      const key = stableStringify(record);
      kept.set(key, (kept.get(key) ?? 0) + 1);
    }
    for (const record of Array.isArray(visit.prescriptionCorrections) ? visit.prescriptionCorrections : []) {
      const key = stableStringify(record);
      if (kept.get(key) > 0) { kept.set(key, kept.get(key) - 1); continue; }
      dropped.push({ visitId: visit.id, patientId: visit.patientId ?? null, index: null, kind: "correction", name: record?.name ?? null,
        prescribedAt: record?.correctedAt ?? null, medication: record });
    }
  }
  return dropped;
}

export function validateForceReason(reason) {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (text.length < FORCE_REASON_MIN || text.length > FORCE_REASON_MAX) {
    throw new PrescriptionRetentionError(
      `--reason must be ${FORCE_REASON_MIN} to ${FORCE_REASON_MAX} characters explaining why saved prescription records may be removed`,
      "PRESCRIPTION_FORCE_REASON_INVALID");
  }
  return text;
}

// The refusal: names the operation, the count, and the exact way to proceed.
export function retentionRefusal(operation, dropped) {
  const n = dropped.length;
  return new PrescriptionRetentionError(
    `${operation} would remove ${n} saved prescription record${n === 1 ? "" : "s"} (${[...new Set(dropped.map((d) => d.visitId))].slice(0, 5).join(", ")}). ` +
    "Prescription records are kept for at least five years; nothing was changed. To proceed anyway, rerun with " +
    "--force-prescription --reason \"<why>\" (10 to 500 characters). The removal is audited and the entries stay in the protected revision history.");
}

// #196: a correction record backed by a controlled-substance log correction row (controlledEntryId) can never be removed
// by recovery, even with --force-prescription: the log row is immutable, so dropping the visit's record would make the
// entry current on the visit while every report still shows it voided or superseded. Corrections of ordinary entries
// follow the forced path above (refused unless forced; the forced removal is audited and kept in protected history).
export function lockedCorrections(dropped) {
  return dropped.filter((item) => item.kind === "correction" && typeof item.medication?.controlledEntryId === "string" && item.medication.controlledEntryId);
}
export function correctionLockRefusal(operation, locked) {
  const n = locked.length;
  return new PrescriptionRetentionError(
    `${operation} would remove ${n} controlled-substance correction${n === 1 ? "" : "s"} (${[...new Set(locked.map((d) => d.visitId))].slice(0, 5).join(", ")}) ` +
    "that the hash-chained controlled-substance log records permanently, so the visit would disagree with the log. Nothing was changed, " +
    "and --force-prescription cannot override this. Restore or revert to a state that keeps the correction, or record a new correction instead.",
    "PRESCRIPTION_CORRECTION_LOCKED");
}
