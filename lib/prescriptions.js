// FDA prescription record keeping: every medication entry written to a visit is a prescription record and
// must name the prescribing veterinarian, the animal's owner, the date and time, and the clinic location.
// The store completes and checks each NEW entry when it is saved (existing entries are never rewritten):
//   prescribedBy  given by the caller, or the visit's assigned veterinarian; must be on the clinic roster
//   ownerName     always taken from the patient record (trusted), never from the caller
//   prescribedAt  always the server's save time (ISO 8601, UTC)
//   location      always the clinic's configured location (VET_CLINIC_LOCATION), never from the caller
// A missing value refuses the whole change, so no prescription is ever saved incomplete.

export const PRESCRIPTION_RECORD_FIELDS = Object.freeze(["prescribedBy", "ownerName", "prescribedAt", "location"]);
// deaSchedule and deaRegistration (#51, K1) are set by the store on scheduled entries only (lib/controlledSubstances.js).
// prescriberId and prescriberStaffId (#196) are the prescriber's roster id and linked staff id at save time: the stable
// identity a later void or amendment is signed against (lib/prescriptionCorrections.js), since a display name can change
// or be reused.
export const SERVER_SET_FIELDS = Object.freeze(["ownerName", "prescribedAt", "location", "deaSchedule", "deaRegistration", "prescriberId", "prescriberStaffId"]);
export const MAX_LOCATION_CHARS = 300;

export class PrescriptionRecordError extends Error {
  constructor(message) {
    super(message);
    this.name = "PrescriptionRecordError";
    this.code = "PRESCRIPTION_RECORD_INCOMPLETE";
    this.status = 400;
    this.expose = true;
  }
}

export function clinicLocation(env = process.env) {
  const value = typeof env.VET_CLINIC_LOCATION === "string" ? env.VET_CLINIC_LOCATION.trim() : "";
  return value && value.length <= MAX_LOCATION_CHARS ? value : null;
}

const norm = (name) => String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();

// Returns the roster's spelling of a veterinarian's name, or null when the name is not on the roster.
export function rosterName(name, vetNames) {
  const wanted = norm(name);
  if (!wanted) return null;
  return vetNames.find((vet) => norm(vet) === wanted) ?? null;
}

// medications: the NEW entries from one change. Returns them completed, or throws PrescriptionRecordError.
// vets (optional, the active roster with ids) records the stable prescriber identity; pinnedPrescriberId (trusted, the
// #196 correction path only) chooses the prescriber by roster id instead of by name.
export function completePrescriptions(medications, { patient, assignedVeterinarian, vetNames, vets, location, now, pinnedPrescriberId }) {
  if (!medications?.length) return medications;
  const problems = new Set();
  if (!location) problems.add("the clinic location is not configured (set VET_CLINIC_LOCATION)");
  const ownerName = typeof patient?.owner?.name === "string" ? patient.owner.name.trim() : "";
  if (!patient) problems.add("the visit's patient record was not found");
  else if (!ownerName) problems.add("the patient record has no owner name");
  const roster = Array.isArray(vets) ? vets : null;
  const names = roster ? roster.map((vet) => vet.name) : vetNames;
  if (!Array.isArray(names)) problems.add("the veterinarian roster is unavailable");
  const completed = medications.map((entry) => {
    let vet = null;
    let prescribedBy = null;
    if (pinnedPrescriberId && roster) {
      vet = roster.find((candidate) => candidate.id === pinnedPrescriberId) ?? null;
      prescribedBy = vet?.name ?? null;
      if (!vet) problems.add("the original prescriber is not an active veterinarian on the clinic roster");
    } else {
      const named = entry.prescribedBy ?? assignedVeterinarian;
      prescribedBy = Array.isArray(names) ? rosterName(named, names) : null;
      if (Array.isArray(names) && !prescribedBy) {
        problems.add(named
          ? `prescribing veterinarian "${String(named).slice(0, 200)}" is not on the clinic roster`
          : `no prescribing veterinarian for "${String(entry.name).slice(0, 200)}" (pass prescribedBy or assign a veterinarian to the visit)`);
      }
      const matches = roster && prescribedBy ? roster.filter((candidate) => rosterName(prescribedBy, [candidate.name])) : [];
      if (matches.length > 1) problems.add(`more than one veterinarian on the clinic roster is named "${String(prescribedBy).slice(0, 200)}"`);
      vet = matches.length === 1 ? matches[0] : null;
    }
    const identity = {
      ...(typeof vet?.id === "string" && vet.id ? { prescriberId: vet.id } : {}),
      ...(typeof vet?.staffId === "string" && vet.staffId ? { prescriberStaffId: vet.staffId } : {}),
    };
    return { ...entry, prescribedBy, ownerName, prescribedAt: now, location, ...identity };
  });
  if (problems.size) throw new PrescriptionRecordError(`Prescription record incomplete: ${[...problems].join("; ")}. Nothing was saved.`);
  return completed;
}

// Strips the server-set fields from caller input so they can only ever come from trusted sources.
export function withoutServerFields(medications) {
  return medications?.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => !SERVER_SET_FIELDS.includes(key))));
}
