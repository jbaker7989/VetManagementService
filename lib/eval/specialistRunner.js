// #163 MA-32: runs a specialist suite (lib/eval/specialists/) through the real specialist path and builds its report.
// Each case: the suite's synthetic context -> SPECIALISTS[agentId].prepare (skip, a code-decided draft such as the
// triage red-flag override, or model input) -> lib/agents/specialistDraft.js modelDraft (request, model, JSON, validate,
// one retry) -> the suite's pure scorer. callModel({ agentId, golden, prompt, attempt }) answers the model:
//   replayCaller   the suite's fixed recordings (CI, every pull request)
//   liveCaller     a configured provider model through the production specialist session and budget (operator CLI)
//   syntheticCaller  the scripted provider on that same session path, with no network (harness evidence only)
import { readFile } from "node:fs/promises";
import path from "node:path";
import { SPECIALISTS } from "../agents/specialists.js";
import { TRIGGER_EVENTS } from "../agents/events.js";
import { agentRegistry } from "../agents/registry.js";
import { DraftNotVerified, modelDraft } from "../agents/specialistDraft.js";
import { SYNTHETIC_MODEL } from "./synthetic.js";
import { providerApiKey } from "../agentModel.js";
import { SPECIALIST_SUITES } from "./specialists/index.js";
import { currentSpecialistBehavior, loadSpecialistCases, loadSpecialistThresholds, specialistReportFields, specialistReportHash, specialistSuiteDigest, validCounts } from "./specialistReport.js";

export { loadSpecialistCases };
export const REPLAY_MODEL = Object.freeze({ provider: "none", id: "reference-replay" });

export function replayCaller(suite) {
  return async ({ golden, attempt }) => {
    const { responses } = JSON.parse(await readFile(path.join(suite.recordingsDir, `${golden.id}.json`), "utf8"));
    if (!Array.isArray(responses) || typeof responses[attempt] !== "string") throw new Error("No recorded response");
    return responses[attempt];
  };
}

// The evaluation key (VET_EVAL_API_KEY, else the provider's own environment key) is installed on each session in memory,
// as the clinical worker and the Rx evaluation session do.
export function liveCaller({ model, env = process.env, sessionOptions = {} }) {
  const apiKey = env.VET_EVAL_API_KEY || providerApiKey(model.provider, env) || null;
  return async ({ agentId, prompt }) => {
    const { createSpecialistSession, runSpecialistModel } = await import("../agents/specialistSession.js");
    return runSpecialistModel({ agentId, prompt }, { sessionFactory: (id) => createSpecialistSession(id, { model, env, apiKey, ...sessionOptions }) });
  };
}

// script: loadSyntheticScript's result. Each model call is one session answered by the case's next scripted message.
export function syntheticCaller(script) {
  const queues = new Map();
  return async ({ agentId, golden, prompt }) => {
    if (!queues.has(golden.id)) queues.set(golden.id, script.responsesFor(golden.id));
    const next = queues.get(golden.id).shift();
    if (!next) throw new Error("No scripted response");
    const { registerSyntheticProvider } = await import("./synthetic.js");
    // No credential of any kind reaches the scripted provider.
    return liveCaller({ model: SYNTHETIC_MODEL, env: {}, sessionOptions: { apiKey: null, prepareRuntime: (runtime) => registerSyntheticProvider(runtime, [next]) } })({ agentId, prompt });
  };
}

export async function runSpecialistCase(suite, golden, { callModel }) {
  const { agentId } = suite;
  const context = suite.context(golden);
  const prepared = SPECIALISTS[agentId].prepare(context);
  const outcome = { path: "model", skip: null, params: null, notes: [], errors: [], modelCalls: 0 };
  if (prepared.skip) Object.assign(outcome, { path: "skip", skip: prepared.skip });
  else if (prepared.draft) Object.assign(outcome, { path: "code", params: prepared.draft.params, notes: prepared.draft.notes ?? [] });
  else {
    const event = agentRegistry.get(agentId).triggers.find((name) => TRIGGER_EVENTS.includes(name)) ?? TRIGGER_EVENTS[0];
    try {
      const ask = (prompt, attempt) => { outcome.modelCalls++; return callModel({ agentId, golden, prompt, attempt }); };
      Object.assign(outcome, await modelDraft({ agentId, context, prepared, event, ask }));
    } catch (error) {
      if (!(error instanceof DraftNotVerified)) throw Object.assign(error, { outcome });
      Object.assign(outcome, { path: "error", errors: error.errors });
    }
  }
  return { outcome, ...suite.score(golden, outcome) };
}

// mode: "replay" | "live" | "synthetic". A live or synthetic run names its model; replay is the reference recording.
export async function evaluateSpecialist({ agentId, mode = "replay", model, callModel, suites = SPECIALIST_SUITES, behaviorDigest = currentSpecialistBehavior }) {
  const suite = Object.hasOwn(suites, agentId) ? suites[agentId] : null;
  if (!suite) throw new Error("Unknown specialist suite");
  if (!["replay", "live", "synthetic"].includes(mode)) throw new Error("Unknown evaluation mode");
  const measured = mode === "replay" ? { ...REPLAY_MODEL } : mode === "synthetic" ? { ...SYNTHETIC_MODEL } : model;
  if (!measured?.provider || !measured?.id) throw new Error("A live evaluation names its model");
  const caller = callModel ?? (mode === "replay" ? replayCaller(suite) : null);
  if (!caller) throw new Error("A live evaluation needs a model caller");
  const cases = await loadSpecialistCases(suite);
  const thresholds = await loadSpecialistThresholds(suite);
  const results = [];
  for (const golden of cases) {
    try {
      const { valid, metrics, counts } = await runSpecialistCase(suite, golden, { callModel: caller });
      if (!validCounts(counts)) throw new Error("Invalid case counts");
      results.push({ id: golden.id, category: agentId, valid, metrics, ...(counts === undefined ? {} : { counts }) });
    } catch (error) {
      // Scored as failed (an under-triaged, undrafted case for triage) and counted as an execution error.
      const outcome = { path: "error", skip: null, params: null, notes: [], errors: [], modelCalls: error?.outcome?.modelCalls ?? 0 };
      const { metrics, counts } = suite.score(golden, outcome);
      results.push({ id: golden.id, category: agentId, valid: false, metrics, ...(validCounts(counts) && counts !== undefined ? { counts } : {}), error: "Case execution failed" });
    }
  }
  const report = { ...specialistReportFields(agentId), mode, model: { provider: measured.provider, id: measured.id }, thresholds, cases: results,
    suiteSha256: await specialistSuiteDigest(cases, suite), behaviorSha256: await behaviorDigest(agentId), totals: suite.summarize(results, thresholds) };
  report.sha256 = specialistReportHash(report);
  return report;
}
