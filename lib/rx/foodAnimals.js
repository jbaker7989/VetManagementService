// MA-10 (#52): food-animal species for extra-label (AMDUCA, 21 CFR part 530) withdrawal-time records.
// Self-contained on purpose: the general species-synonym fix (#72) is separate.
// Conservative: companion horses and pet rabbits also match, because the patient record does not say
// whether the animal may enter the food chain. The veterinarian records that in withdrawalTime.

export const FOOD_ANIMAL_SPECIES = Object.freeze([
  "cattle", "swine", "sheep", "goat", "horse", "chicken", "turkey", "duck", "farmed fish", "rabbit",
]);

const SYNONYMS = Object.freeze({
  cattle: ["cattle", "cow", "bovine", "bull", "steer", "heifer", "calf", "calves", "ox", "oxen", "beef", "dairy cattle"],
  swine: ["swine", "pig", "porcine", "hog", "sow", "boar", "piglet", "gilt", "barrow"],
  sheep: ["sheep", "ovine", "lamb", "ewe", "ram"],
  goat: ["goat", "caprine"],
  horse: ["horse", "equine", "pony", "mare", "stallion", "gelding", "foal", "donkey", "mule"],
  chicken: ["chicken", "hen", "rooster", "broiler", "pullet", "poultry"],
  turkey: ["turkey"],
  duck: ["duck"],
  "farmed fish": ["farmed fish", "fish", "salmon", "trout", "tilapia", "catfish"],
  rabbit: ["rabbit", "meat rabbit"],
});
const LOOKUP = new Map(Object.entries(SYNONYMS).flatMap(([canonical, words]) => words.map((word) => [word, canonical])));
// Companion species whose final word collides with a food-animal synonym.
const NOT_FOOD = new Set(["guinea pig", "sea horse", "seahorse", "goldfish", "betta fish", "tropical fish", "aquarium fish"]);

const singular = (word) => {
  if (LOOKUP.has(word)) return word;
  for (const [suffix, replacement] of [["ies", "y"], ["es", ""], ["s", ""]]) {
    if (word.endsWith(suffix) && LOOKUP.has(word.slice(0, -suffix.length) + replacement)) return word.slice(0, -suffix.length) + replacement;
  }
  return word;
};

// Returns the canonical FOOD_ANIMAL_SPECIES member for a free-text species, or null.
export function foodAnimalSpecies(species) {
  if (typeof species !== "string") return null;
  const words = species.toLowerCase().replace(/[-_]+/g, " ").replace(/[^a-z ]+/g, " ").trim().split(/\s+/).filter(Boolean).map(singular);
  if (!words.length) return null;
  const phrase = words.join(" ");
  if (NOT_FOOD.has(phrase) || NOT_FOOD.has(words.slice(-2).join(" "))) return null;
  return LOOKUP.get(phrase) ?? LOOKUP.get(words.slice(-2).join(" ")) ?? LOOKUP.get(words.at(-1)) ?? null;
}

export const isFoodAnimalSpecies = (species) => foodAnimalSpecies(species) !== null;
