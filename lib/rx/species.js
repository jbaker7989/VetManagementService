import { speciesIn } from "./ecfrParser.js";

// Keep the catalog vocabulary authoritative. Explicit patient-record synonyms
// also make the small supported alias set visible at this boundary.
const SYNONYMS = new Map([
  ["canine", "dog"], ["canines", "dog"], ["puppy", "dog"], ["puppies", "dog"],
  ["feline", "cat"], ["felines", "cat"], ["kitten", "cat"], ["kittens", "cat"],
  ["kid", "goat"], // The catalog vocabulary recognizes only the plural "kids".
]);

// Livestock sex, age and production words can also be part of a breed name.
// They identify a patient species only when they are the entire trimmed value.
const WEAK_TERMS = new Set([
  "bull", "bulls", "kid", "kids", "layer", "layers", "boar", "boars", "sow", "sows",
  "gilt", "gilts", "steer", "steers", "heifer", "heifers", "pullet", "pullets",
  "poult", "poults", "broiler", "broilers", "mare", "mares", "stallion", "stallions",
  "foal", "foals", "calf", "calves", "lamb", "lambs", "ewe", "ewes",
]);

export function canonicalSpecies(text) {
  if (typeof text !== "string") return { species: null, reason: "unrecognized" };
  text = text.trim();
  if (!WEAK_TERMS.has(text.toLowerCase())) {
    text = text.replace(/\b[a-z]+\b/gi, word => WEAK_TERMS.has(word.toLowerCase()) ? " " : word);
  }
  const matches = new Set(speciesIn(text));
  for (const word of text.toLowerCase().match(/\b[a-z]+\b/g) ?? []) {
    if (SYNONYMS.has(word)) matches.add(SYNONYMS.get(word));
  }
  if (matches.size !== 1) return { species: null, reason: matches.size ? "ambiguous" : "unrecognized" };
  return { species: [...matches][0], reason: null };
}
