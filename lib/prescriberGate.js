import { rosterName } from './prescriptions.js';
import { scheduleForEntry } from './rx/dea.js';
import { createDrugCatalog } from './rx/drugCatalog.js';

let catalog;
// The default schedule lookup: the bundled FDA catalog plus the known-controlled names (lib/rx/dea.js).
export function defaultScheduleOf(entry) {
  catalog ??= createDrugCatalog();
  return scheduleForEntry(entry, { catalog });
}

// K2, widened by MA-23: every new medication entry is a prescription record that names a veterinarian, so every one
// needs that veterinarian's own sign-off. The proposing agent chooses which optional fields to send (fdaReference
// among them), so no field it controls may decide who can approve.
export function needsPrescriberSignOff(entry) {
  return entry !== null && typeof entry === "object";
}

// K1: proposal is the proposed visit fields, merged with the current visit's assignment.
// No actor or request data can change which prescriptions require sign-off.
export function prescriberRequirement(proposal, { roster, scheduleOf = defaultScheduleOf }) {
  const medications = proposal?.medications?.filter((entry) => needsPrescriberSignOff(entry, { scheduleOf })) ?? [];
  if (!medications.length) return { required: false, prescribedBy: null, staffId: null, reason: null };
  const names = medications.map((entry) => rosterName(entry.prescribedBy ?? proposal.assignedVeterinarian, roster.map((vet) => vet.name)));
  const prescribedBy = names[0] ?? medications[0].prescribedBy ?? proposal.assignedVeterinarian ?? null;
  const blocked = (reason) => ({ required: true, prescribedBy, staffId: null, reason });
  if (names.some((name) => !name)) return blocked('unknown_prescriber');
  if (new Set(names).size !== 1) return blocked('multiple_prescribers');
  const matches = roster.filter((vet) => rosterName(prescribedBy, [vet.name]));
  if (matches.length !== 1) return blocked('ambiguous_prescriber');
  const staffId = matches[0].staffId ?? null;
  return { required: true, prescribedBy, staffId, reason: staffId ? null : 'unlinked_prescriber' };
}
