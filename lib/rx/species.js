import { speciesIn } from "./ecfrParser.js";

// Keep the catalog vocabulary authoritative. Explicit patient-record synonyms
// also make the small supported alias set visible at this boundary.
const SYNONYMS = new Map([
  ["canine", "dog"], ["canines", "dog"], ["puppy", "dog"], ["puppies", "dog"],
  ["feline", "cat"], ["felines", "cat"], ["kitten", "cat"], ["kittens", "cat"],
]);

export function canonicalSpecies(text) {
  if (typeof text !== "string") return { species: null, reason: "unrecognized" };
  const matches = new Set(speciesIn(text));
  for (const word of text.toLowerCase().match(/\b[a-z]+\b/g) ?? []) {
    if (SYNONYMS.has(word)) matches.add(SYNONYMS.get(word));
  }
  if (matches.size !== 1) return { species: null, reason: matches.size ? "ambiguous" : "unrecognized" };
  return { species: [...matches][0], reason: null };
}
