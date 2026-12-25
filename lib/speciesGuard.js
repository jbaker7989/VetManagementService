// #52 species rule for saved extra-label (AMDUCA) records, shared by the normal write path (lib/store.js
// commitChangeIn and patientProblem) and, since #131, by recovery revert and snapshot restore. One rule: a visit's
// extra-label entries are checked with extraLabelProblem (lib/extraLabel.js) against the patient's species.
// Recovery evaluates the exact post-operation patients and visits; a refusal is overridden only by #53's
// --force-prescription --reason, audited as prescription.force_species with a protected revision.
import { isDeepStrictEqual } from "node:util";
import { isToken } from "./auditEvents.js";
import { extraLabelProblem } from "./extraLabel.js";
import { FORCE_REASON_MAX, FORCE_REASON_MIN, PrescriptionRetentionError } from "./prescriptionRetention.js";

export const PRESCRIPTION_FORCE_SPECIES_ACTION = "prescription.force_species";
export const PRESCRIPTION_FORCE_SPECIES_REVISION = "prescription_force_species";
const SHOWN_VISITS = 5;

const extraLabelEntries = (visit) => (Array.isArray(visit?.medications)
  ? visit.medications.filter((entry) => entry !== null && typeof entry === "object" && entry.extraLabel === true)
  : []);

// #52's rule for one visit: why its extra-label entries cannot stand for a patient of this species, or null.
export function visitExtraLabelProblem(visit, species) {
  const entries = extraLabelEntries(visit);
  return entries.length ? extraLabelProblem(entries, { species }) : null;
}

// A patient change that sets a new species re-checks the extra-label entries already saved on that patient's
// visits (a food-animal species needs their withdrawal time). Returns the refusal naming the visit, or null.
export function speciesChangeProblem(existing, fields, visits) {
  if (!existing || !Object.hasOwn(fields, "species") || fields.species === existing.species) return null;
  for (const visit of visits) {
    if (visit.patientId !== existing.id) continue;
    const problem = visitExtraLabelProblem(visit, fields.species);
    if (problem) return `Species change refused: visit ${visit.id} would hold an extra-label record that no longer meets the rules. ${problem}`;
  }
  return null;
}

const byId = (records) => {
  const map = new Map();
  for (const record of Array.isArray(records) ? records : []) if (record && typeof record.id === "string") map.set(record.id, record);
  return map;
};
const MISSING = Symbol("missing patient");
// The species a visit is judged under: its patient's species (null and absent alike), or MISSING.
const speciesOf = (patients, patientId) => (patients.has(patientId) ? patients.get(patientId).species ?? null : MISSING);

// #131: the visits a revert or restore would leave with an extra-label record that #52's rule refuses.
// current and proposed are { patients, visits } before and after the operation. A proposed visit with extra-label
// entries is judged when the operation changes its species context (new visit, other patient, other species,
// patient removed or added) or its extra-label entries (key order ignored); untouched visits are not re-judged. A
// visit whose post-operation patient is missing always fails closed, even with a withdrawal time.
// Returns [{ visitId, patientId, entries }] in proposed-visit order.
export function speciesRecoveryProblems(current = {}, proposed = {}) {
  const beforePatients = byId(current.patients);
  const afterPatients = byId(proposed.patients);
  const beforeVisits = byId(current.visits);
  const affected = [];
  for (const visit of Array.isArray(proposed.visits) ? proposed.visits : []) {
    const entries = extraLabelEntries(visit);
    if (!entries.length) continue;
    const species = speciesOf(afterPatients, visit.patientId);
    const was = beforeVisits.get(visit.id);
    const unchanged = was && speciesOf(beforePatients, was.patientId) === species && was.patientId === visit.patientId &&
      isDeepStrictEqual(extraLabelEntries(was), entries);
    if (unchanged) continue;
    // A missing patient fails closed whatever the entries say (review finding 1): with no patient there is no
    // species to check the record against, so even a withdrawal time cannot make it safe.
    if (species === MISSING || extraLabelProblem(entries, { species })) {
      affected.push({ visitId: visit.id, patientId: visit.patientId ?? null, entries });
    }
  }
  return affected;
}

// The refusal: value-free (visit ids only, never drug, species, patient or detail text), bounded, and naming the
// only override.
export function speciesRefusal(operation, affected) {
  const ids = [...new Set(affected.map((a) => (isToken(a?.visitId) ? a.visitId : "unnamed visit")))];
  const shown = ids.slice(0, SHOWN_VISITS).join(", ");
  const more = ids.length > SHOWN_VISITS ? ` and ${ids.length - SHOWN_VISITS} more` : "";
  return new PrescriptionRetentionError(
    `${operation} would leave visit${ids.length === 1 ? "" : "s"} ${shown}${more} with an extra-label record that does not meet the ` +
    "rules for the patient's species after the operation (a food-animal or unrecorded species needs a withdrawal time; " +
    "a visit whose patient is missing never meets them). " +
    `Nothing was changed. To proceed anyway, rerun with --force-prescription --reason "<why>" (${FORCE_REASON_MIN} to ${FORCE_REASON_MAX} characters). ` +
    "The override is audited as prescription.force_species and the entries are kept in the protected revision history.",
    "PRESCRIPTION_SPECIES");
}
