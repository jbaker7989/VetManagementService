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
