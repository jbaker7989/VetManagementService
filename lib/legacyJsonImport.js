// #209 DEP-04: the one-time legacy JSON import decision. Pure: no storage, no filesystem.
//
// Startup never reads legacy files (lib/store.js). An operator runs `npm run migrate:legacy-json -- --source <dir>`
// (scripts/migrate-legacy-json.js); the store re-makes this decision inside the import transaction
// (store.importLegacyJson). The ledger is database meta `migration_provenance`, written by the #15 cutover body.

// Closed refusal vocabulary. Messages are fixed and value-free: never a path, record value or clinic identifier.
export const REFUSAL_MESSAGES = Object.freeze({
  NO_SOURCE: "The source directory holds no patients.json or visits.json",
  CLINIC_MISMATCH: "The source, configured and database clinic identities do not agree",
  TARGET_NOT_EMPTY: "The destination already holds clinic records that were not imported from legacy JSON",
  ALREADY_IMPORTED_DIFFERENT: "The destination already imported a different legacy source",
  // #293: another import holds the destination's import lock (scripts/migrate-legacy-json.js); nothing was written.
  IMPORT_IN_PROGRESS: "Another legacy JSON import into this destination is running",
  BACKUP_DIR_UNUSABLE: "The backup directory cannot be opened to sync retained copies",
});

export class LegacyImportRefusal extends Error {
  constructor(code) {
    if (!Object.hasOwn(REFUSAL_MESSAGES, code)) throw new Error("Unknown legacy import refusal");
    super(`Legacy JSON import refused: ${REFUSAL_MESSAGES[code]}`);
    this.name = "LegacyImportRefusal";
    this.code = code;
    this.expose = true;
  }
}

// Only the clinical collections identify a source (spec clarification 3): a change log in a live data directory keeps
// growing after cutover through the compatibility projection.
const COLLECTION_FILES = ["patients.json", "visits.json"];
const collectionIdentity = (files) => (Array.isArray(files) ? files : [])
  .filter((entry) => COLLECTION_FILES.includes(entry?.name))
  .map((entry) => `${entry.name}:${entry.sha256}`)
  .sort()
  .join("|");

// source: { files: [{ name, sha256, size }], clinicId }   (clinicId = the source's .clinic-id marker or null)
// target: { patientCount, visitCount, revisionCount, provenance, boundClinicId }
// configuredClinicId: --clinic-id or VET_CLINIC_ID, or null/undefined
// -> { action: "import", clinicId } | { action: "already_imported", clinicId } | { action: "refuse", code }
export function decideLegacyImport({ source, target, configuredClinicId = null }) {
  const identities = [source.clinicId, configuredClinicId, target.boundClinicId].filter((value) => value !== null && value !== undefined);
  if (new Set(identities).size > 1) return { action: "refuse", code: "CLINIC_MISMATCH" };
  const clinicId = identities[0] ?? null;
  const identity = collectionIdentity(source.files);
  if (!identity) return { action: "refuse", code: "NO_SOURCE" };
  const prior = collectionIdentity(target.provenance?.sources);
  if (prior) return prior === identity ? { action: "already_imported", clinicId } : { action: "refuse", code: "ALREADY_IMPORTED_DIFFERENT" };
  if (target.patientCount > 0 || target.visitCount > 0 || target.revisionCount > 0) return { action: "refuse", code: "TARGET_NOT_EMPTY" };
  return { action: "import", clinicId };
}

// One value-free line for operators: outcome, closed code and counts only.
export function legacyImportReport(result) {
  if (result.code) return `legacy-json import: ${result.outcome} (${result.code})`;
  const counts = result.patientCount === undefined ? "" : ` patients=${result.patientCount} visits=${result.visitCount} changes=${result.changeCount}`;
  return `legacy-json import: ${result.outcome}${counts}`;
}
