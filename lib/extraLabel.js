// MA-10 (#52): extra-label (AMDUCA, 21 CFR part 530) prescription records. The Rx agent never recommends
// extra-label use; a veterinarian records it manually, with a justification, the labeled use it departs from
// and, for food animals, a withdrawal time. Entries are always prescriber-signed (lib/prescriberGate.js).
import { isFoodAnimalSpecies } from "./rx/foodAnimals.js";

export const EXTRA_LABEL_FIELDS = Object.freeze(["extraLabel", "extraLabelJustification", "extraLabelDeparture", "withdrawalTime"]);
export const EXTRA_LABEL_DEPARTURES = Object.freeze(["species", "dose", "indication", "route"]);
export const JUSTIFICATION_CHARS = Object.freeze({ min: 20, max: 1000 });
export const WITHDRAWAL_CHARS = Object.freeze({ min: 1, max: 200 });

const within = (value, { min, max }) => typeof value === "string" && value.trim().length >= min && value.trim().length <= max;
const label = (entry) => `"${String(entry?.name ?? "medication").slice(0, 200)}"`;

function entryProblem(entry, species) {
  const fields = EXTRA_LABEL_FIELDS.filter((field) => entry?.[field] !== undefined);
  if (entry?.extraLabel !== true) {
    return fields.length ? `${label(entry)} has extra-label fields (${fields.join(", ")}) but is not marked extraLabel: true` : null;
  }
  if (!within(entry.extraLabelJustification, JUSTIFICATION_CHARS)) {
    return `extra-label ${label(entry)} needs a justification (extraLabelJustification) of ${JUSTIFICATION_CHARS.min} to ${JUSTIFICATION_CHARS.max} characters`;
  }
  const departure = entry.extraLabelDeparture;
  if (!Array.isArray(departure) || !departure.length || departure.some((d) => !EXTRA_LABEL_DEPARTURES.includes(d)) || new Set(departure).size !== departure.length) {
    return `extra-label ${label(entry)} needs extraLabelDeparture: the labeled use it departs from, one or more distinct values of ${EXTRA_LABEL_DEPARTURES.join(", ")}`;
  }
  if (entry.withdrawalTime !== undefined && !within(entry.withdrawalTime, WITHDRAWAL_CHARS)) {
    return `extra-label ${label(entry)} withdrawalTime must be ${WITHDRAWAL_CHARS.min} to ${WITHDRAWAL_CHARS.max} characters`;
  }
  if (entry.withdrawalTime === undefined) {
    const unknown = typeof species !== "string" || !species.trim();
    if (unknown) return `the patient's species is not recorded, so extra-label ${label(entry)} needs a withdrawal time (withdrawalTime)`;
    if (isFoodAnimalSpecies(species)) return `extra-label ${label(entry)} for a food-animal species needs an extended withdrawal time (withdrawalTime)`;
  }
  return null;
}

// medications: the NEW entries from one change; species: the trusted patient record's species.
// Returns why the change cannot be saved, or null. One bad entry refuses the whole change.
export function extraLabelProblem(medications, { species } = {}) {
  for (const entry of medications ?? []) {
    const problem = entryProblem(entry, species);
    if (problem) return `Extra-label record incomplete: ${problem}. Nothing was saved.`;
  }
  return null;
}
