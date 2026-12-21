// Reproduce the catalog coverage report without network access or clinic data.
// Run: node specs/071-rx-species-quotes/probe.mjs
import { readFileSync } from "node:fs";
import { speciesSubsections } from "../../lib/rx/conditions.js";

const { drugs } = JSON.parse(readFileSync(new URL("../../agent-home/rx/fda-approved-drugs.json", import.meta.url)));
const shapes = new Map([
  ["Nested wrapper / chained paragraph numbering", ["520.1660d"]],
  ["Colon Amount label", ["522.90c"]],
  ["Age-prefixed species heading", ["522.468"]],
  ["Alternative or combined Conditions heading", ["522.956", "522.1182"]],
  ["Dose prose without a supported species declaration or numeric dose", ["522.1020", "522.1503", "522.2340"]],
  ["No Amount clause", ["524.402"]],
  ["Species embedded after a preparation heading", ["524.960"]],
]);
const counts = { all: { parsed: 0, total: drugs.length } };
const failuresByShape = {};
const missingSpecies = [];
for (const section of drugs) {
  const result = speciesSubsections(section);
  if (result.ok && [...result.bySpecies.values()].some(value => value.amount)) counts.all.parsed++;
  else {
    const shape = [...shapes].find(([, citations]) => citations.some(cfr => section.cfr === `21 CFR ${cfr}`))?.[0]
      ?? (section.species.length ? "Other unsupported layout" : "No canonical species evidence (including unsupported species)");
    (failuresByShape[shape] ??= []).push(section.cfr);
  }
  const missing = [];
  for (const name of section.species) {
    const count = counts[name] ??= { parsed: 0, total: 0 };
    count.total++;
    if (result.ok && result.bySpecies.get(name)?.amount) count.parsed++;
    else missing.push(name);
  }
  if (missing.length) missingSpecies.push({ cfr: section.cfr, missing, partiallyParsed: result.ok });
}
for (const count of Object.values(counts)) count.percent = Number((100 * count.parsed / count.total).toFixed(2));
console.log(JSON.stringify({ counts, failuresByShape, missingSpecies }, null, 2));
