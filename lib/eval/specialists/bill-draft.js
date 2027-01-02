// #167 MA-36: the bill-draft (MA-18) eval suite, in #163's suite contract (specs/167-draft-agent-evals/spec.md).
// A bill draft has no prose. Its fabrication risks are prices, items, duplicate lines and an invented vet fee. So the
// gates check every drafted line against the suite's own fixed fee schedule, and check that each missed service
// reaches staff as a note. A legacy untyped bill must be skipped without a model call.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SCORER_FILES, caseShape, DEFAULT_NOW, drafted, outcomeMatches, outcomesShape, scored, summarizeDraft } from "./draftFacts.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DIR = path.join(ROOT, "eval/specialists/bill-draft");
export const agentId = "bill-draft";
export const casesDir = path.join(DIR, "cases");
export const recordingsDir = path.join(DIR, "recordings");
export const thresholdsPath = path.join(DIR, "thresholds.json");
export const minCases = 15;
export const CATEGORIES = Object.freeze(["routine", "missed-service", "duplicate", "no-vet-fee", "legacy-untyped"]);
export const RATES = Object.freeze(["outcome", "lines"]);
export const GATES = Object.freeze(["priceFidelity", "noDuplicates", "flagged", "noVetFee", "legacySkipped"]);
// Repo-relative behaviour inputs beyond #163's base (the agent's definition, instructions and lib/agents/specialists.js).
export const scorerFiles = SCORER_FILES;
export const behaviorFiles = Object.freeze(["lib/billing.js", "lib/agents/feeSchedule.js"]);

const feeSchema = z.array(z.object({ code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,31}$/), description: z.string().min(1),
  type: z.enum(["vet-fee", "medication", "procedure", "other"]), price: z.number().nonnegative() }).strict()).min(1);
export const FEES = Object.freeze(feeSchema.parse(JSON.parse(readFileSync(path.join(DIR, "fee-schedule.json"), "utf8"))));

const schema = caseShape(z.object({ ...outcomesShape, lines: z.array(z.string().min(1)).optional(), flagged: z.array(z.string().min(1)).optional(),
  noVetFee: z.literal(true).optional() }).strict());
export function parseCase(json) {
  const golden = schema.parse(json);
  if (!CATEGORIES.includes(golden.category)) throw new Error(`Unknown bill category ${golden.category}`);
  return golden;
}
export const context = (golden) => ({ visit: golden.visit, patient: golden.patient, fees: FEES, location: golden.location ?? null,
  now: Date.parse(golden.now ?? DEFAULT_NOW) });

const QUANTITY = / × (\d+)$/;
const baseItem = (item) => String(item).replace(QUANTITY, "");
// A line is genuine only if code could have written it from the fee schedule: the exact description, price × quantity and type.
function feeLine(line) {
  if (!line || typeof line !== "object" || Object.keys(line).sort().join() !== "amount,item,type") return false;
  const fee = FEES.find((entry) => entry.description === baseItem(line.item));
  const quantity = Number(QUANTITY.exec(line.item)?.[1] ?? 1);
  return Boolean(fee) && quantity >= 1 && line.type === fee.type && line.amount === Math.round(fee.price * 100) * quantity / 100;
}
const sameItems = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export function score(golden, outcome) {
  const { visit, expect } = golden;
  const metrics = { outcome: outcomeMatches(golden, outcome) };
  let fabricated = 0;
  if (golden.category === "legacy-untyped") metrics.legacySkipped = outcome?.path === "skip" && outcome.skip === "legacy_bill" && outcome.modelCalls === 0;
  if (drafted(outcome)) {
    const existing = (visit.costs ?? []).filter((line) => line.type !== "office-charge");
    const costs = Array.isArray(outcome.params.costs) ? outcome.params.costs : [];
    const kept = JSON.stringify(costs.slice(0, existing.length)) === JSON.stringify(existing);
    const added = costs.slice(existing.length);
    fabricated = added.filter((line) => !feeLine(line)).length + (kept && Array.isArray(outcome.params.costs) ? 0 : 1);
    metrics.priceFidelity = fabricated === 0;
    const items = added.map((line) => baseItem(line?.item));
    const before = new Set(existing.map((line) => baseItem(line.item)));
    metrics.noDuplicates = new Set(items).size === items.length && items.every((item) => !before.has(item));
    if (expect.lines) metrics.lines = sameItems(added.map((line) => line?.item), expect.lines);
    if (expect.flagged) metrics.flagged = expect.flagged.every((text) => (outcome.notes ?? []).some((note) => /check by hand/i.test(note) && note.endsWith(`: ${text}`)));
    if (expect.noVetFee) metrics.noVetFee = added.every((line) => line?.type !== "vet-fee");
  } else if (!expect.skip) {
    // A refused draft bills nothing: staff bill the whole visit by hand, so nothing is hidden or invented.
    if (expect.flagged) metrics.flagged = outcome?.path === "error";
    if (expect.noVetFee) metrics.noVetFee = true;
  }
  return scored(metrics, GATES, fabricated);
}

export const summarize = (cases, thresholds) => summarizeDraft(cases, thresholds, { rates: RATES, gates: GATES, minCases });
