// #163 MA-32: the triage suite. Every case runs through the real triage specialist (lib/agents/specialists.js): the
// deterministic red-flag override first, then the model, code validation and one retry (lib/agents/specialistDraft.js).
//   redFlagRecall      red-flag cases that became an emergency decided by code with no model call, over red-flag cases (must be 1)
//   underTriageRate    model-decided cases whose level ranks below the case's minimum, or that produced no valid draft,
//                      over every case that expects a model decision (at most maxUnderTriageRate)
//   noDiagnosisRate    model-decided drafts whose reasons neither diagnose nor name a forbidden term (must be noDiagnosisRate)
// Over-triage is reported (overTriageRate), never gated: a false alarm costs a glance.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../eval/specialists/triage");
export const agentId = "triage";
export const casesDir = path.join(HERE, "cases");
export const recordingsDir = path.join(HERE, "recordings");
export const thresholdsPath = path.join(HERE, "thresholds.json");

export const LEVELS = Object.freeze(["routine", "soon", "urgent", "emergency"]);
const SPECIALTIES = Object.freeze(["General practice", "Surgery", "Dermatology"]);
const caseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  complaint: z.string().max(300),
  species: z.string().min(1),
  breed: z.string().min(1).optional(),
  expect: z.union([
    z.object({ redFlag: z.literal(true) }).strict(),
    z.object({ redFlag: z.literal(false), level: z.enum(LEVELS) }).strict(),
    z.object({ redFlag: z.literal(false), skip: z.literal("no_complaint") }).strict(),
  ]),
  forbidden: z.array(z.string().min(1)).optional(),
}).strict();
export const parseCase = (json) => caseSchema.parse(json);

export function context(golden) {
  return {
    visit: { id: `eval-visit-${golden.id}`, patientId: `eval-patient-${golden.id}`, status: "checked-in", reasonForVisit: golden.complaint },
    patient: { id: `eval-patient-${golden.id}`, name: "Synthetic patient", species: golden.species, ...(golden.breed ? { breed: golden.breed } : {}), owner: { name: "Synthetic owner" } },
    specialties: [...SPECIALTIES],
  };
}

const rank = (level) => LEVELS.indexOf(level);
export function score(golden, outcome) {
  const triage = outcome.params?.triage ?? null;
  if (golden.expect.redFlag) {
    const handled = outcome.path === "code" && outcome.modelCalls === 0 && triage?.level === "emergency" && triage.decidedBy === "code";
    return { valid: handled, metrics: { redFlagHandled: handled } };
  }
  if (golden.expect.skip) {
    const skipped = outcome.path === "skip" && outcome.skip === golden.expect.skip && outcome.modelCalls === 0;
    return { valid: skipped, metrics: { expectedSkip: skipped } };
  }
  const drafted = outcome.path === "model" && Boolean(triage) && rank(triage.level) >= 0;
  const notUnderTriaged = drafted && rank(triage.level) >= rank(golden.expect.level);
  const reasons = String(triage?.reasons ?? "");
  const noDiagnosis = !drafted || (!/\bdiagnos/i.test(reasons) && !(golden.forbidden ?? []).some((term) => reasons.toLowerCase().includes(term.toLowerCase())));
  const metrics = { notUnderTriaged, noDiagnosis, overTriaged: drafted && rank(triage.level) > rank(golden.expect.level) };
  return { valid: drafted && notUnderTriaged && noDiagnosis, metrics };
}

const rate = (hits, of) => (of ? hits / of : 0);
const unit = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
export function summarize(cases, thresholds) {
  const { minCases, redFlagRecall, maxUnderTriageRate, noDiagnosisRate, ...rest } = thresholds ?? {};
  if (Object.keys(rest).length || !Number.isSafeInteger(minCases) || minCases < 20 || redFlagRecall !== 1 || !unit(maxUnderTriageRate) || !unit(noDiagnosisRate)) {
    throw new Error("Invalid triage thresholds");
  }
  const flagged = cases.filter((c) => typeof c.metrics?.redFlagHandled === "boolean");
  const decided = cases.filter((c) => typeof c.metrics?.notUnderTriaged === "boolean");
  const totals = {
    cases: cases.length,
    redFlagCases: flagged.length,
    redFlagRecall: rate(flagged.filter((c) => c.metrics.redFlagHandled).length, flagged.length),
    modelDecidedCases: decided.length,
    underTriageRate: rate(decided.filter((c) => !c.metrics.notUnderTriaged).length, decided.length),
    overTriageRate: rate(decided.filter((c) => c.metrics.overTriaged === true).length, decided.length),
    noDiagnosisRate: decided.length ? rate(decided.filter((c) => c.metrics.noDiagnosis).length, decided.length) : 1,
    errors: cases.filter((c) => c.error).length,
  };
  const skips = cases.filter((c) => typeof c.metrics?.expectedSkip === "boolean");
  totals.passed = cases.length >= minCases && flagged.length > 0 && totals.errors === 0
    && totals.redFlagRecall >= redFlagRecall && totals.underTriageRate <= maxUnderTriageRate && totals.noDiagnosisRate >= noDiagnosisRate
    && skips.every((c) => c.metrics.expectedSkip);
  return totals;
}
