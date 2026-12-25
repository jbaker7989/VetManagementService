// Acceptance of model output is deterministic and uses the full bundled catalog section.
import { z } from "zod";
import { canonicalSpecies } from "./species.js";
import { speciesSubsections } from "./conditions.js";
import { drugNames, drugNameIndex, namedDrugs } from "./drugNames.js";

const text = z.string().trim().min(1);
const freeText = text.max(300);
export const recommendationOptionSchema = z.object({
  cfr: text, name: text, route: text, rxOnly: z.boolean(), species: z.array(text).min(1),
  labelAmountQuote: z.string().min(1), indicationsQuote: z.string().min(1),
  cautions: z.array(z.object({ text: freeText, source: z.enum(["label", "clinical-knowledge"]) }).strict()).max(5),
}).strict();
const envelope = {
  catalogAsOf: text, species: text, noApprovedOption: z.boolean(), noApprovedOptionReason: freeText.nullable(),
  options: z.array(z.unknown()).max(5), questions: z.array(freeText).max(5), rejectedCount: z.number().int().nonnegative(),
};
// Published output contract. Individual malformed options are rejected without hiding valid siblings.
export const recommendationSchema = z.object({ ...envelope, catalogVersion: text.optional(), options: z.array(recommendationOptionSchema).max(5) }).strict();
const envelopeSchema = z.object(envelope).strict();
const whitespace = (value) => value.replace(/\s+/gu, " ").trim();
const quotedIn = (quote, section) => Boolean(whitespace(quote)) && whitespace(section.text).includes(whitespace(quote));
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const sameSpecies = (a, b) => {
  const canonical = canonicalSpecies(a).species;
  return canonical !== null && canonical === canonicalSpecies(b).species;
};
const dose = /\d+(\.\d+)?\s?(mg|mcg|µg|mL|IU|g)(\/|\s+per\s+)/i;
const labelCautionIn = (caution, section, subsection) => caution.source === "label" && Boolean(section) && (
  (quotedIn(caution.text, section) && quotedIn(caution.text, { text: subsection?.text ?? "" })) ||
  (section.notices ?? []).some(notice => typeof notice.summary === "string" && quotedIn(caution.text, { text: notice.summary }))
);
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const completeAmount = (quote, amount) => {
  const wanted = whitespace(quote);
  const full = whitespace(amount);
  return wanted === full || [...sentences.segment(full)].some(({ segment }) => {
    const sentence = segment.trim();
    return sentence.endsWith(".") && sentence === wanted;
  });
};

export function extractJson(text) {
  if (typeof text !== "string") throw new Error("Expected a JSON object");
  const input = text.trim();
  const fence = /^```json\s*\n([\s\S]*?)\n```$/u.exec(input);
  const value = JSON.parse(fence ? fence[1] : input);
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("Expected a JSON object");
  return value;
}

export function validateRecommendation(raw, { catalog, species }) {
  species = canonicalSpecies(species).species;
  const invalid = (errors) => ({ recommendation: null, rejected: [], errors });
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error.issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`));
  const value = parsed.data;
  const errors = [];
  if (!species || !sameSpecies(value.species, species)) errors.push("species must match the patient species");
  if (value.catalogAsOf !== catalog.asOf) errors.push("catalogAsOf must match the catalog date");
  if (value.noApprovedOption && value.options.length) errors.push("noApprovedOption requires zero options");
  if (value.noApprovedOption && !value.noApprovedOptionReason) errors.push("noApprovedOption requires a reason");
  if (!value.noApprovedOption && value.noApprovedOptionReason !== null) errors.push("noApprovedOptionReason must be null when options are proposed");
  if (errors.length) return invalid(errors);

  const rejected = [];
  const options = [];
  const fields = value.questions.map((text, index) => ({ text, path: `questions.${index}` }));
  if (value.noApprovedOptionReason !== null) fields.push({ text: value.noApprovedOptionReason, path: "noApprovedOptionReason" });
  const acceptedSections = [];
  const acceptedCitations = new Set();
  let missingSubsection = false;
  for (const [index, rawOption] of value.options.entries()) {
    const option = recommendationOptionSchema.safeParse(rawOption);
    const cfr = typeof rawOption?.cfr === "string" ? rawOption.cfr : null;
    const reject = (reason) => rejected.push({ index, cfr, reason });
    if (!option.success) {
      // Free-text limits fail the entire response, rather than quietly dropping an option.
      for (const issue of option.error.issues) {
        if (issue.code === "too_big" && issue.path[0] === "cautions") errors.push(`options.${index}.${issue.path.join(".")}: ${issue.message}`);
      }
      reject(option.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      continue;
    }
    const item = option.data;
    const section = catalog.get(item.cfr);
    const conditions = section ? speciesSubsections(section) : null;
    const subsection = conditions?.ok ? conditions.bySpecies.get(species.toLowerCase()) : null;
    if (!section) { reject("cfr is not in the approved catalog"); continue; }
    if (section.status === "withdrawn") { reject("drug is withdrawn"); continue; }
    const reasons = [];
    if (!section.species.some((s) => sameSpecies(s, species)) || !item.species.some((s) => sameSpecies(s, species)) ||
        item.species.some((s) => !section.species.some((approved) => sameSpecies(s, approved)))) reasons.push("species is not approved in this section");
    if (!section.name.toLowerCase().startsWith(item.name.toLowerCase())) reasons.push("name does not match the section name");
    if (item.rxOnly !== section.prescriptionOnly) reasons.push("rxOnly does not match the section");
    if (!same(item.route, section.route)) reasons.push("route does not match the section");
    if (!subsection) {
      reasons.push("species subsection not found");
      missingSubsection = true;
    }
    if (!quotedIn(item.labelAmountQuote, section)) reasons.push("labelAmountQuote is not an exact section substring");
    else if (subsection && !completeAmount(item.labelAmountQuote, subsection.amount)) reasons.push(`labelAmountQuote is not a complete Amount sentence for ${species}`);
    if (!quotedIn(item.indicationsQuote, section)) reasons.push("indicationsQuote is not an exact section substring");
    else if (subsection && !quotedIn(item.indicationsQuote, { text: subsection.indications })) reasons.push(`indicationsQuote is not from the ${species} subsection`);
    if (item.cautions.some((caution) => caution.source === "label" && !labelCautionIn(caution, section, subsection))) reasons.push("label caution is not an exact section substring");
    if (reasons.length) { reject(reasons.join("; ")); continue; }
    if (acceptedCitations.has(section.cfr)) { reject("duplicate citation"); continue; }
    acceptedCitations.add(section.cfr);
    acceptedSections.push(section);
    // Only accepted cautions enter the vet's answer. Hidden rejected/duplicate
    // options cannot invalidate otherwise verified output with their free text.
    for (const [cautionIndex, caution] of item.cautions.entries()) fields.push({
      text: caution.text, path: `options.${index}.cautions.${cautionIndex}.text`,
      trustedLabel: labelCautionIn(caution, section, subsection),
    });
    options.push({ ...item, cfr: section.cfr, name: section.name, route: section.route, rxOnly: section.prescriptionOnly, species: [...section.species] });
  }
  const names = drugNameIndex(catalog);
  const allowed = new Set(acceptedSections.flatMap(section => [...drugNames(section)].flatMap(name => [...namedDrugs(name, names)])));
  for (const field of fields) {
    if (!field.trustedLabel && dose.test(field.text)) errors.push(`${field.path}: dose is not permitted in free text`);
    for (const name of namedDrugs(field.text, names)) {
      if (!allowed.has(name)) errors.push(`${field.path}: drug ${name} is not among accepted options`);
    }
  }
  if (errors.length) return { recommendation: null, rejected, errors };
  // An undetermined label cannot become a successful empty answer. Reuse the
  // consultation's existing retry/unverifiable path (HTTP 422) when none survive.
  if (missingSubsection && !options.length) return { recommendation: null, rejected, errors: ["species subsection not found"] };
  return { recommendation: { ...value, catalogAsOf: catalog.asOf, catalogVersion: catalog.catalogVersion, species, options, rejectedCount: rejected.length }, rejected, errors: [] };
}

// Render only accepted data; raw output and rejected options never enter the answer.
export function renderRecommendation(value) {
  const lines = [];
  if (value.noApprovedOption) lines.push(`No approved option: ${value.noApprovedOptionReason}`);
  else if (!value.options.length) lines.push("No verified options were returned.");
  for (const [index, option] of value.options.entries()) {
    lines.push(`${index + 1}. ${option.name} (${option.cfr}); ${option.route}; ${option.rxOnly ? "prescription only" : "not prescription only"}.`,
      `Label amount: ${option.labelAmountQuote}`, `Indications: ${option.indicationsQuote}`);
    for (const alert of option.safetyAlerts ?? []) lines.push(`Safety alert (checked by code): ${alert.text}`);
    for (const caution of option.cautions) lines.push(`Caution (${caution.source === "label" ? "label" : "general clinical knowledge to verify"}): ${caution.text}`);
  }
  for (const question of value.questions) lines.push(`Question: ${question}`);
  lines.push(`Label information from the FDA approved animal drug regulations (as of ${value.catalogAsOf}). The prescribing veterinarian must confirm the drug, dose, quantity and schedule.`);
  return lines.join("\n");
}
