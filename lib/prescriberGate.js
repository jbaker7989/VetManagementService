import { rosterName } from './prescriptions.js';
import { scheduleForEntry } from './rx/dea.js';
import { createDrugCatalog } from './rx/drugCatalog.js';

let catalog;
// The default schedule lookup: the bundled FDA catalog plus the known-controlled names (lib/rx/dea.js).
export function defaultScheduleOf(entry) {
  catalog ??= createDrugCatalog();
  return scheduleForEntry(entry, { catalog });
}

// K2: the one rule for which medication entries need the prescribing veterinarian's own sign-off:
// an FDA-cited entry, an extra-label entry (#52), or a DEA-scheduled drug (#51, scheduleForEntry).
export function needsPrescriberSignOff(entry, { scheduleOf }) {
  return entry.fdaReference != null || entry.extraLabel === true || scheduleOf(entry) != null;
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
