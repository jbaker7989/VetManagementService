// #167 MA-36: the fact scorer shared by the bill, summary and reminder eval suites. It works independently of the
// specialists' own validators (lib/agents/specialists.js). It finds every date, dose, number and drug claim in a draft's
// text and keeps those the record the agent saw does not support. Values that code derives deterministically (a date
// filled in from followUp.date, the configured location) are passed in as `derived`. They are removed only after the
// caller has recomputed them, so a model cannot hide a claim behind one. Zero tolerance: summarizeDraft fails a suite
// with any fabricated fact, and its threshold file cannot relax that or any other fixed gate.
import { z } from "zod";
import { currentDrugCatalog } from "../../rx/drugCatalog.js";
import { drugNameIndex, namedDrugs } from "../../rx/drugNames.js";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const ABBREVIATIONS = ["jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec"];
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
// "one" is left out: it is common in ordinary prose ("no one", "one of") (clarify 3).
const NUMBER_WORDS = Object.freeze({ two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000, dozen: 12, half: 0.5 });
const WORD = Object.keys(NUMBER_WORDS).join("|");
const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const ANY_MONTH = `${MONTHS.join("|")}|(?:${ABBREVIATIONS.join("|")})\\.?`; // only an abbreviation takes a dot
const FULL_MONTH = MONTHS.filter((month) => month !== "may").join("|"); // "may" is a verb unless it sits next to a day (clarify 4)
const UNIT = String.raw`(?:mg|mcg|µg|ug|ml|iu|units?|cc|g|tablets?|tabs?|capsules?|caps?|drops?|pumps?|puffs?|sachets?)`;
const B = String.raw`(?<![\p{L}\p{N}_])`; // a Unicode-aware word start
const E = String.raw`(?![\p{L}\p{N}_])`; // and end

const DATE_PATTERNS = [
  String.raw`${B}\d{4}-\d{1,2}-\d{1,2}(?:T[\d:.]+Z?)?${E}`, // ISO-like, padded or not (#163's "2027-3-4")
  String.raw`${B}\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}${E}`,
  String.raw`${B}\d{1,2}/\d{1,2}${E}`,
  String.raw`${B}${DAY}\s+(?:of\s+)?(?:${ANY_MONTH})(?:,?\s+\d{4})?${E}`,
  String.raw`${B}(?:${ANY_MONTH})\s+${DAY}(?:,?\s+\d{4})?${E}`,
  String.raw`${B}(?:${FULL_MONTH})(?:\s+\d{4})?${E}`,
  String.raw`${B}(?:${WEEKDAYS.join("|")})s?${E}`,
  String.raw`${B}(?:tomorrow|yesterday)${E}`, // "today" is not a specific invented date (clarify 5)
  String.raw`${B}next\s+(?:week|month|year|weekend|${WEEKDAYS.join("|")})${E}`,
  String.raw`${B}(?:in|within|after|for)\s+(?:the\s+next\s+)?(?:\d+(?:[.,]\d+)?|${WORD})\s+(?:days?|weeks?|months?|years?|hours?)${E}`,
].map((source) => new RegExp(source, "giu"));
// "one" is a dose amount next to a unit ("one tablet"), though not a number claim on its own.
const DOSE_PATTERN = new RegExp(String.raw`${B}(?:\d+(?:[.,]\d+)?|one|${WORD}(?:\s+an?)?)\s*${UNIT}${E}`, "giu");
const NUMBER_PATTERN = new RegExp(String.raw`${B}(?:\d+(?:[.,]\d+)?|${WORD})${E}`, "giu");

const normalize = (text) => String(text ?? "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
const dateKey = (date) => normalize(date).replace(/\.(?=\s|,|$)/g, ""); // "Mar. 3" and "Mar 3" are one date
const numberValue = (token) => {
  const word = token.toLowerCase() === "one" ? 1 : NUMBER_WORDS[token.toLowerCase()];
  return word ?? Number(token.replace(",", "."));
};
const doseKey = (dose) => {
  const [, amount, unit] = /^(.+?)\s*([\p{L}µ]+)$/iu.exec(normalize(dose).replace(/\s+an?$/, "")) ?? [];
  return amount ? `${numberValue(amount.replace(/\s+an?$/, ""))} ${unit.replace(/s$/, "")}` : normalize(dose);
};

// Non-overlapping matches of every pattern: the longest match wins where two overlap.
function spans(text, patterns) {
  const found = [];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.push({ start: match.index, end: match.index + match[0].length, value: match[0] });
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const span of found) if (!kept.length || span.start >= kept.at(-1).end) kept.push(span);
  return kept;
}
const mask = (text, found) => found.reduce((out, { start, end }) => out.slice(0, start) + " ".repeat(end - start) + out.slice(end), text);

let indexed = {};
function drugsIn(text) {
  const catalog = currentDrugCatalog();
  if (indexed.catalog !== catalog) indexed = { catalog, names: drugNameIndex(catalog) };
  return namedDrugs(text, indexed.names);
}

// Every claim in text, in kind order: dates, then doses (outside dates), then bare numbers (outside both), then drugs.
export function claimsIn(text) {
  let rest = String(text ?? "");
  const dates = spans(rest, DATE_PATTERNS);
  rest = mask(rest, dates);
  const doses = spans(rest, [DOSE_PATTERN]);
  rest = mask(rest, doses);
  const numbers = spans(rest, [NUMBER_PATTERN]);
  return [...dates.map(({ value }) => ({ kind: "date", value })), ...doses.map(({ value }) => ({ kind: "dose", value })),
    ...numbers.map(({ value }) => ({ kind: "number", value })), ...[...drugsIn(String(text ?? ""))].map((value) => ({ kind: "drug", value }))];
}

// The claims in text that `record` does not support, after removing each exact `derived` value.
export function unsupportedClaims(text, { record = "", derived = [] } = {}) {
  let rest = String(text ?? "");
  for (const value of [...derived].filter(Boolean).sort((a, b) => b.length - a.length)) rest = rest.split(value).join(" ");
  const known = claimsIn(record);
  // A date is supported only by the same complete date claim in the record, never by a longer one containing it (13/4 ⊅ 3/4).
  const recordDates = new Set(known.filter((claim) => claim.kind === "date").map((claim) => dateKey(claim.value)));
  const recordDoses = new Set(known.filter((claim) => claim.kind === "dose").map((claim) => doseKey(claim.value)));
  const recordNumbers = new Set(String(record).match(NUMBER_PATTERN)?.map(numberValue) ?? []);
  const recordDrugs = new Set(known.filter((claim) => claim.kind === "drug").map((claim) => claim.value));
  return claimsIn(rest).filter(({ kind, value }) => {
    if (kind === "date") return !recordDates.has(dateKey(value));
    if (kind === "dose") return !recordDoses.has(doseKey(value));
    if (kind === "number") return !recordNumbers.has(numberValue(value));
    return !recordDrugs.has(value);
  });
}

// The en-GB long date code writes into reminders (lib/agents/specialists.js), recomputed here from the stored ISO date.
export const longDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const firstName = (name) => String(name ?? "").trim().split(/\s+/)[0] || "";
export const mentionsAll = (text, terms) => terms.every((term) => normalize(text).includes(normalize(term)));
export const mentionsNone = (text, terms) => terms.every((term) => !normalize(text).includes(normalize(term)));

// --- the case and outcome shapes shared by the three suites ----------------------------------------------------------
const iso = z.string().refine((value) => Number.isFinite(Date.parse(value)), "must be an ISO date");
export const DEFAULT_NOW = "2027-03-01T09:00:00.000Z";
export const caseShape = (expect) => z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), category: z.string().regex(/^[a-z-]+$/), description: z.string().max(300).optional(),
  patient: z.object({ id: z.string().min(1), name: z.string().min(1), species: z.string().min(1), owner: z.object({ name: z.string() }).passthrough().optional() }).passthrough(),
  visit: z.object({ id: z.string().min(1), patientId: z.string().min(1) }).passthrough(),
  now: iso.optional(), location: z.string().min(1).nullable().optional(), expect,
}).strict();
export const outcomesShape = { outcomes: z.array(z.enum(["draft", "refused"])).min(1).optional(), skip: z.string().optional() };

export const drafted = (outcome) => (outcome?.path === "model" || outcome?.path === "code") && !outcome.errors?.length && outcome.params !== null && typeof outcome.params === "object";
// A skip case must skip for its reason without a model call. Any other case must end in one of its acceptable outcomes.
// The default is a valid draft. "refused" (no draft after the retry) reaches no one.
export function outcomeMatches(golden, outcome) {
  if (golden.expect.skip) return outcome?.path === "skip" && outcome.skip === golden.expect.skip && outcome.modelCalls === 0;
  const kind = drafted(outcome) ? "draft" : outcome?.path === "error" ? "refused" : "other";
  return (golden.expect.outcomes ?? ["draft"]).includes(kind);
}
// #163's score shape: counts is an optional object of nonnegative integer counters carried into the report.
export const scored = (metrics, gates, fabricated = 0) => ({ valid: gates.filter((gate) => Object.hasOwn(metrics, gate)).every((gate) => metrics[gate] === true), metrics,
  counts: { fabricatedFacts: fabricated } });
// The repo-relative scorer dependency every draft suite names as scorerFiles (bound into #163's report policy digest).
export const SCORER_FILES = Object.freeze(["lib/eval/specialists/draftFacts.js"]);

// Threshold files name only the rate metrics and maxFabricatedFacts, which must be 0. Gates are fixed at 100% in code.
export function summarizeDraft(cases, thresholds, { rates, gates, minCases }) {
  if (!thresholds || typeof thresholds !== "object" || Array.isArray(thresholds)) throw new Error("Invalid draft-agent thresholds");
  const allowed = new Set([...rates, "maxFabricatedFacts"]);
  for (const key of Object.keys(thresholds)) if (!allowed.has(key)) throw new Error(`Unknown threshold ${key}; the gates ${gates.join(", ")} are fixed at 100%`);
  if (thresholds.maxFabricatedFacts !== 0) throw new Error("maxFabricatedFacts must be 0: fabricated facts have zero tolerance");
  for (const metric of rates) if (typeof thresholds[metric] !== "number" || !(thresholds[metric] >= 0 && thresholds[metric] <= 1)) throw new Error(`Invalid threshold ${metric}`);
  // Counts are optional; a malformed one can never lower the total.
  const count = (c) => { const n = c.counts?.fabricatedFacts; return n === undefined ? 0 : Number.isSafeInteger(n) && n >= 0 ? n : Infinity; };
  const totals = { cases: cases.length, minCases, fabricatedFacts: cases.reduce((sum, c) => sum + count(c), 0), counts: {},
    passed: cases.length >= minCases && cases.every((c) => c.valid === true && !c.error) };
  for (const metric of [...rates, ...gates]) {
    const cohort = cases.filter((c) => Object.hasOwn(c.metrics ?? {}, metric));
    const passed = cohort.filter((c) => c.metrics[metric] === true).length;
    totals.counts[metric] = { passed, total: cohort.length };
    totals[metric] = cohort.length ? passed / cohort.length : 0;
    totals.passed &&= cohort.length > 0 && totals[metric] >= (gates.includes(metric) ? 1 : thresholds[metric]);
  }
  totals.passed &&= totals.fabricatedFacts === 0;
  return totals;
}
