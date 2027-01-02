// #163 MA-32: the registered specialist evaluation suites, one per draft agent (suite id = agent id). Code-owned: a
// report is evidence only for a suite listed here (lib/eval/specialistReport.js). #167 adds bill-draft, visit-summary
// and owner-reminder. An agent with no suite has no way to gain evidence, so it stays locked.
//
// A suite module exports:
//   agentId                              the draft agent it measures
//   casesDir, recordingsDir, thresholdsPath   absolute paths under eval/specialists/<agentId>/
//   parseCase(json) -> golden            throws on an invalid case; golden.id matches /^[a-z0-9-]+$/
//   context(golden) -> { visit, patient, specialties?, fees?, location?, now? }   synthetic data only
//   score(golden, outcome) -> { valid, metrics: { [name]: boolean }, counts?: { [name]: non-negative integer } }  pure
//   summarize(cases, thresholds) -> { passed, ...rates }                          pure; throws on malformed thresholds
//   behaviorFiles (optional)             extra repo-relative files that decide the agent's behaviour
//   scorerFiles (optional)               extra repo-relative files the scorer uses; bound into the report policy digest
// outcome: { path: "skip" | "code" | "model" | "error", skip, params, notes, errors, modelCalls }
// Recording: recordingsDir/<caseId>.json = { "responses": ["<attempt 1 text>", "<optional retry text>"] }
import * as triage from "./triage.js";
import * as billDraft from "./bill-draft.js";
import * as visitSummary from "./visit-summary.js";
import * as ownerReminder from "./owner-reminder.js";

export const SPECIALIST_SUITES = Object.freeze({ triage, "bill-draft": billDraft, "visit-summary": visitSummary, "owner-reminder": ownerReminder });
