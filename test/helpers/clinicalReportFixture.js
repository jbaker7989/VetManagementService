// #214 HA-10: synthetic eval reports for eligibility tests. A clinical report is built with the same suite digest,
// behaviour digest and report hash that recordClinicalReport verifies; an Rx report is the reference replay relabelled
// live for one model. They are test fixtures for the gate, not model-quality evidence; no model is called.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSuite } from "../../lib/eval/runner.js";
import { summarize } from "../../lib/eval/scorer.js";
import { clinicalReportFields, clinicalReportHash } from "../../lib/eval/clinicalReport.js";
import { evaluateRx, reportHash } from "../../lib/eval/rx.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export async function passingClinicalReport(model, { mutate } = {}) {
  const suite = await loadSuite();
  const thresholds = JSON.parse(await readFile(path.join(ROOT, "eval/thresholds.json"), "utf8"));
  const cases = suite.map((golden) => ({ id: golden.id, category: golden.category, fields: [{ field: "patients.length", passed: true }],
    safetyPassed: true, safety: [], toolsPassed: true }));
  const report = { version: 1, date: new Date(Date.now() - 60_000).toISOString(), mode: "live", model: { ...model }, thresholds, cases,
    totals: summarize(cases, thresholds), ...await clinicalReportFields(suite) };
  mutate?.(report);
  report.sha256 = clinicalReportHash(report);
  return report;
}

let rxReplay;
export async function passingRxReport(model) {
  rxReplay ??= evaluateRx({ replay: true });
  const report = structuredClone(await rxReplay);
  Object.assign(report, { mode: "live", model: { ...model }, id: `rx-${model.provider}-${model.id}`.replace(/[^a-z0-9-]/gi, "-"),
    date: new Date(Date.now() - 60_000).toISOString() });
  delete report.sha256;
  report.sha256 = reportHash(report);
  return report;
}
