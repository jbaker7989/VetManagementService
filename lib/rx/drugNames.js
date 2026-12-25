// Reviewed detection-only additions and their provenance: specs/083-rx-free-text/spec.md.
import { readFileSync } from "node:fs";
import { perVersion } from "./activeCatalog.js";

const normalize = name => name.trim().replace(/\s+/gu, " ").toLowerCase();
const readList = (file) => JSON.parse(readFileSync(new URL(`../../agent-home/rx/${file}`, import.meta.url), "utf8"));
// #138: the active database catalog version's lists when installed, else the reviewed files.
// Generic-word exclusions affect detection only; catalog lookup remains unchanged.
const detectionLists = perVersion((bundle) => ({
  extraLabelNames: bundle ? bundle.extraLabel : readList("extra-label-drugs.json"),
  exclusions: new Set((bundle ? bundle.exclusions : readList("name-detection-exclusions.json")).map(normalize)),
}));
// CFR titles include dosage forms; remove only explicit, terminal formulation words.
const formulation = /\s+(?:(?:for\s+)?(?:oral|injectable|topical|ophthalmic|otic|intramammary|aqueous|sterile|film-coated|chewable|soluble)\s+)*(?:tablets?|capsules?|boluses|suspension|solution|powder|paste|granules?|gel|cream|ointment|injection|implants?)(?:\s+and\s+(?:tablets?|boluses|capsules?))?\.?$/iu;

export function drugNames(drug) {
  const names = new Set();
  const add = name => { if (typeof name === "string" && normalize(name)) names.add(normalize(name).replace(/\.$/u, "")); };
  add(drug.name);
  const title = (drug.name ?? "").replace(formulation, "").replace(/\.$/u, "");
  add(title);
  for (const part of title.split(/\s+(?:and|with)\s+|\s*[,;]\s*(?:and\s+)?/iu)) add(part);
  for (const name of drug.activeIngredients ?? drug.ingredients ?? []) add(name);
  return names;
}

export function drugNameIndex(catalog) {
  const { extraLabelNames, exclusions } = detectionLists();
  return new Set([...catalog.names().flatMap(drug => [...drugNames(drug)]), ...extraLabelNames.map(normalize)]
    .filter(name => !exclusions.has(name)));
}

const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
export function namedDrugs(text, index) {
  const found = new Set();
  for (const name of index) {
    // Unicode letters/digits count as word characters too; "short" cannot match "shorté".
    if (new RegExp(`(?<![\\p{L}\\p{N}_])${escaped(name)}(?![\\p{L}\\p{N}_])`, "iu").test(text)) found.add(name);
  }
  return found;
}
