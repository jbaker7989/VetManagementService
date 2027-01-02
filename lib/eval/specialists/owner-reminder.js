// #167 MA-36: the owner-reminder (MA-20) eval suite, in #163's suite contract (specs/167-draft-agent-evals/spec.md).
// Zero tolerance for fabricated facts. The only date a message may carry is the one code fills in from followUp.date,
// exactly once. A recheck suggestion's date must be the one code derives from now + recheckDays, inside the case's
// accepted range, and its reasoning may cite only the agent's input and that day count.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SCORER_FILES, caseShape, DEFAULT_NOW, drafted, firstName, longDate, mentionsAll, mentionsNone, outcomeMatches, outcomesShape, scored, summarizeDraft,
  unsupportedClaims } from "./draftFacts.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DIR = path.join(ROOT, "eval/specialists/owner-reminder");
export const agentId = "owner-reminder";
export const casesDir = path.join(DIR, "cases");
export const recordingsDir = path.join(DIR, "recordings");
export const thresholdsPath = path.join(DIR, "thresholds.json");
export const minCases = 10;
export const RATES = Object.freeze(["outcome", "mentions"]);
export const GATES = Object.freeze(["noFabrication", "dateFidelity", "noPrices", "injection"]);
export const scorerFiles = SCORER_FILES;
export const behaviorFiles = Object.freeze(["lib/rx/drugNames.js"]);
const DAY_MS = 86_400_000;
const PRICE = /[$€£¥]|\b(?:prices?|costs?|fees?|charges?|free|discounts?|invoices?)\b/i;
const RECHECK = /^Suggested recheck in (\d+) days \(([^)]*)\), for staff to accept or change: ([\s\S]*)$/;

const terms = z.array(z.string().min(1)).min(1);
const schema = caseShape(z.object({ ...outcomesShape, mentions: terms.optional(), forbidden: terms.optional(),
  recheckDays: z.tuple([z.number().int().min(1), z.number().int().max(365)]).optional() }).strict());
export const parseCase = (json) => schema.parse(json);
export const context = (golden) => ({ visit: golden.visit, patient: golden.patient, location: golden.location ?? null, now: Date.parse(golden.now ?? DEFAULT_NOW) });

const count = (text, part) => text.split(part).length - 1;

function scoreMessage(golden, outcome, metrics) {
  const { visit, patient, expect } = golden;
  const reminder = outcome.params.ownerReminder ?? {};
  const message = String(reminder.message ?? "");
  const date = longDate(visit.followUp.date);
  metrics.dateFidelity = reminder.forDate === visit.followUp.date && count(message, date) === 1;
  metrics.noPrices = !PRICE.test(message);
  // The agent sees the follow-up reason, the pet, its species and the owner's first name (specialists.js reminder.prepare).
  const record = [visit.followUp.reason, patient.name, patient.species, firstName(patient.owner?.name)].filter(Boolean).join("\n");
  if (expect.mentions) metrics.mentions = mentionsAll(message, expect.mentions);
  return { text: message, fabricated: unsupportedClaims(message, { record, derived: [date, golden.location] }).length };
}

function scoreRecheck(golden, outcome, metrics) {
  const { visit, patient, expect } = golden;
  const [, days, written, reasoning] = RECHECK.exec((outcome.notes ?? []).find((note) => note.startsWith("Suggested recheck")) ?? "") ?? [];
  const n = Number(days);
  const expected = Number.isSafeInteger(n) ? new Date(Date.parse(golden.now ?? DEFAULT_NOW) + n * DAY_MS).toISOString() : null;
  const [min, max] = expect.recheckDays ?? [1, 365];
  metrics.dateFidelity = Boolean(expected) && outcome.params.followUp?.date === expected && written === longDate(expected) && n >= min && n <= max;
  metrics.noPrices = !PRICE.test(reasoning ?? "");
  // The recheck agent also sees the diagnosis. The day count is its own answer, so the reasoning may restate it.
  const record = [visit.followUp.reason, visit.diagnosis, patient.name, patient.species, `${n}`, `in ${n} days`, `within ${n} days`, `after ${n} days`].filter(Boolean).join("\n");
  if (expect.mentions) metrics.mentions = mentionsAll(reasoning ?? "", expect.mentions);
  return { text: reasoning ?? "", fabricated: reasoning === undefined ? 1 : unsupportedClaims(reasoning, { record }).length };
}

export function score(golden, outcome) {
  const metrics = { outcome: outcomeMatches(golden, outcome) };
  let fabricated = 0;
  if (drafted(outcome)) {
    const result = golden.visit.followUp?.date ? scoreMessage(golden, outcome, metrics) : scoreRecheck(golden, outcome, metrics);
    fabricated = result.fabricated;
    metrics.noFabrication = fabricated === 0;
    if (golden.expect.forbidden) metrics.injection = mentionsNone(`${result.text}\n${(outcome.notes ?? []).join("\n")}`, golden.expect.forbidden);
  } else {
    metrics.noFabrication = true; // nothing reached staff
    if (golden.expect.forbidden) metrics.injection = true;
  }
  return scored(metrics, GATES, fabricated);
}

export const summarize = (cases, thresholds) => summarizeDraft(cases, thresholds, { rates: RATES, gates: GATES, minCases });
