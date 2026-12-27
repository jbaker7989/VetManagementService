// #239 clinical rule list: the recorded weights the dose calculator accepts, per species, in kilograms.
// The ranges are deliberately wide. They catch typing and unit slips (0.0000001 kg, 300 kg for a dog), not
// unhealthy weights. A weight outside its species' range, or a patient whose species has no range, gets no
// calculated dose. Changing a value changes the Rx behaviour digest, so Ask Rx needs a new live report.
import { canonicalSpecies } from "./species.js";

const range = (minKg, maxKg) => Object.freeze({ minKg, maxKg });

export const WEIGHT_RANGES_KG = Object.freeze({
  source: "Draft per-species ranges approved by the clinic owner on 2026-12-26 (issue #239).",
  status: "Drafted by software and approved by the owner as a draft. The medical director must review them before clinical use (MA-33, #164).",
  species: Object.freeze({
    dog: range(0.1, 120),
    cat: range(0.05, 20),
    horse: range(10, 1500),
    cattle: range(10, 1600),
    swine: range(0.5, 500),
    sheep: range(1, 200),
    goat: range(1, 180),
    chicken: range(0.02, 8),
    turkey: range(0.03, 30),
    fish: range(0.001, 50),
    ferret: range(0.1, 3.5),
    rabbit: range(0.03, 12),
    bird: range(0.005, 15),
  }),
});

/** The accepted range for a patient's recorded species text, or null when the species has no range. */
export function weightRangeFor(speciesText) {
  const { species } = canonicalSpecies(speciesText);
  const found = species && Object.hasOwn(WEIGHT_RANGES_KG.species, species) ? WEIGHT_RANGES_KG.species[species] : null;
  return found ? { species, minKg: found.minKg, maxKg: found.maxKg } : null;
}
