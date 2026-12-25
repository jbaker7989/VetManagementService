// MA-26/MA-27: known dangers checked by code, so a caution the model forgets still reaches the veterinarian.
// Alerts inform; they never hide an option, and no alert does not mean a drug is safe. These short lists are a
// starting set and MUST be reviewed by the clinic's medical director before clinical use (docs/devops/multi-agent-rx.md).
import { drugNames } from "./drugNames.js";
import { canonicalSpecies } from "./species.js";

const MDR1_BREEDS = ["collie", "australian shepherd", "aussie", "shetland sheepdog", "sheltie", "english shepherd", "german shepherd",
  "old english sheepdog", "mcnab", "longhaired whippet", "long-haired whippet", "silken windhound"];
const MDR1_DRUGS = ["ivermectin", "milbemycin", "moxidectin", "selamectin", "doramectin", "eprinomectin", "emodepside", "acepromazine", "butorphanol", "loperamide"];
const NSAIDS = ["carprofen", "meloxicam", "firocoxib", "deracoxib", "robenacoxib", "etodolac", "tepoxalin", "mavacoxib", "grapiprant", "ketoprofen",
  "flunixin", "phenylbutazone", "aspirin", "ibuprofen", "naproxen", "diclofenac", "piroxicam"];
const CORTICOSTEROIDS = ["prednisone", "prednisolone", "methylprednisolone", "dexamethasone", "betamethasone", "triamcinolone", "cortisone",
  "hydrocortisone", "isoflupredone", "fludrocortisone"];
const SYSTEMIC = new Set(["oral", "injectable"]);
// An allergy recorded as a class covers its members.
const ALLERGY_CLASSES = [
  [/\bnsaids?\b|non-?steroidal/i, NSAIDS],
  [/\bpenicillins?\b/i, ["penicillin", "amoxicillin", "ampicillin", "cloxacillin", "hetacillin", "ticarcillin"]],
  [/\bcephalosporins?\b/i, ["cefadroxil", "cefpodoxime", "cefovecin", "ceftiofur", "cephapirin", "cephalexin"]],
  [/\bsul(?:fa|pha)s?\b|\bsulfonamides?\b/i, ["sulfadiazine", "sulfadimethoxine", "sulfamethazine", "sulfamethoxazole", "sulfaquinoxaline"]],
  [/\b(?:cortico)?steroids?\b/i, CORTICOSTEROIDS],
];
const RECENT_MS = 30 * 86_400_000;

const has = (text, word) => new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, "iu").test(text);
const some = (text, words) => words.some((word) => has(text, word));
const textOf = (value) => (Array.isArray(value) ? value.join("\n") : typeof value === "string" ? value : "");
// Only a phrase that itself starts with a denial is ignored; anything unclear raises the alert.
const denied = (phrase) => /^(?:none|no|nil|n\/a|nkda|nka|not|denies|unknown)\b/i.test(phrase);
const phrases = (value) => textOf(value).split(/[\n;,.]+|\bbut\b/i).map((phrase) => phrase.trim()).filter((phrase) => phrase && !denied(phrase));

function recentMedications(visits, now) {
  return visits.flatMap((visit) => visit.medications ?? []).filter((entry) => {
    const at = Date.parse(entry.prescribedAt ?? entry.administeredAt ?? "");
    return !Number.isFinite(at) || now - at <= RECENT_MS;
  }).map((entry) => entry.name ?? "");
}

// section: the catalog section of an accepted option. Returns [{ code, text }], fixed wording only.
export function safetyAlerts({ patient, visits = [], section, now = Date.now() }) {
  const drug = [...drugNames(section)].join("\n");
  const current = [textOf(patient.currentMedications), ...recentMedications(visits, now)].join("\n");
  const alerts = [];
  const add = (code, text) => alerts.push({ code, text });

  const allergies = phrases(patient.allergies);
  const allergic = allergies.some((phrase) => [...drugNames(section)].some((name) => has(phrase, name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))) ||
    ALLERGY_CLASSES.some(([pattern, members]) => pattern.test(phrase) && some(drug, members)));
  if (allergic) add("recorded-allergy", "The patient record lists an allergy that matches this drug or its class.");

  if (canonicalSpecies(patient.species).species === "dog" && some(textOf(patient.breed), MDR1_BREEDS) && some(drug, MDR1_DRUGS)) {
    add("mdr1-breed", "This breed can carry the MDR1 (ABCB1) mutation, which raises the risk of neurotoxicity with this drug. Check MDR1 status first.");
  }
  const systemic = SYSTEMIC.has(section.route);
  if (systemic && some(drug, NSAIDS)) {
    if (some(current, NSAIDS)) add("concurrent-nsaid", "The record shows a current or recent NSAID. Do not combine NSAIDs; check the washout period.");
    if (some(current, CORTICOSTEROIDS)) add("nsaid-corticosteroid", "The record shows a current or recent corticosteroid. Combining it with an NSAID raises the risk of gastrointestinal ulceration.");
  } else if (systemic && some(drug, CORTICOSTEROIDS) && some(current, NSAIDS)) {
    add("nsaid-corticosteroid", "The record shows a current or recent NSAID. Combining it with a corticosteroid raises the risk of gastrointestinal ulceration.");
  }
  if (phrases(patient.pregnancyLactation).some((phrase) => /pregnan|lactat|nursing|gestat|whelp|queening/i.test(phrase))) {
    add("pregnancy-lactation", "The patient is recorded as pregnant or lactating. Confirm reproductive safety on the label before use.");
  }
  return alerts;
}
