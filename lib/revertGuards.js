// #90 revert guards for lib/store.js revertChange (reached through lib/backups.js and scripts/restore.js).
// - Reverting a patient creation deletes the patient. That is ALWAYS refused while any visit references the
//   patient: there is no cascade, because there is no safe archive target for live visits. --force does not
//   override it. The operator reverts or reassigns the visits first.
// - Reverting a visit creation deletes the visit. When the visit has medication entries (saved prescription
//   records or not), that is refused unless the operator passes --remove-prescriptions with a 10 to 500
//   character --reason (the #53 reason rules). The removal is audited as visit.revert_prescription_removed and
//   every removed entry stays in a protected revision (kind visit_revert_prescription) with the reason.
import { PrescriptionRetentionError } from "./prescriptionRetention.js";
import { StorageError } from "./storage/errors.js";

export const VISIT_REVERT_PRESCRIPTION_ACTION = "visit.revert_prescription_removed";
export const VISIT_REVERT_PRESCRIPTION_REVISION = "visit_revert_prescription";

const listOrEmpty = (value) => (Array.isArray(value) ? value : []);

// Ids of the visits whose patientId is `patientId`, in visit order.
export function referencingVisits(patientId, visits) {
  return listOrEmpty(visits).filter((visit) => visit && visit.patientId === patientId).map((visit) => visit.id);
}

// The medication entries a revert removes by deleting the visit (`restored` is null): every entry, saved or not.
// A revert that keeps the visit removes none here; #53's droppedPrescriptions guards rewrites of saved entries.
// Returns [{ visitId, patientId, index, name, prescribedAt, medication }].
export function removedMedications(current, restored) {
  if (!current || restored) return [];
  return listOrEmpty(current.medications).flatMap((entry, index) => (entry !== null && typeof entry === "object" ? [{
    visitId: current.id, patientId: current.patientId ?? null, index, name: entry.name ?? null,
    prescribedAt: typeof entry.prescribedAt === "string" ? entry.prescribedAt : null, medication: entry,
  }] : []));
}

export function orphanRefusal(operation, patientId, visitIds) {
  const n = visitIds.length;
  return new StorageError(
    `${operation} would delete patient ${patientId}, but ${n} visit${n === 1 ? "" : "s"} (${visitIds.slice(0, 5).join(", ")}${n > 5 ? ", ..." : ""}) ` +
    `still reference${n === 1 ? "s" : ""} it; nothing was changed. A patient creation is never reverted while visits reference the patient, ` +
    "and --force does not override this. Revert or reassign those visits first.",
    { code: "REVERT_PATIENT_HAS_VISITS", status: 409 });
}

export function removalRefusal(operation, visitId, removed) {
  const n = removed.length;
  return new PrescriptionRetentionError(
    `${operation} would delete visit ${visitId} and its ${n} medication entr${n === 1 ? "y" : "ies"}; nothing was changed. ` +
    "To proceed anyway, rerun with --remove-prescriptions --reason \"<why>\" (10 to 500 characters). The removal is audited " +
    "as visit.revert_prescription_removed and the entries stay in the protected revision history.");
}
