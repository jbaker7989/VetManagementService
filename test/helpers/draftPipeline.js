// #167: a stand-in for #163's lib/eval/specialists/specialistRunner.js until that lands. It calls the production draft
// pipeline in the order lib/agents/jobs.js draft() does: prepare, redactModelValue, buildDraftRequest, then up to two
// attempts of extractJson and validate, the retry prompt carrying the refused errors. It returns #163's outcome shape.
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { SPECIALISTS } from "../../lib/agents/specialists.js";
import { buildDraftRequest } from "../../lib/agents/jobs.js";
import { agentRegistry } from "../../lib/agents/registry.js";
import { redactModelValue, visitNames } from "../../lib/modelPrivacy.js";
import { extractJson } from "../../lib/rx/recommendation.js";

export async function loadCases(suite) {
  const files = (await readdir(suite.casesDir)).filter((name) => name.endsWith(".json")).sort();
  const cases = [];
  for (const file of files) cases.push(suite.parseCase(JSON.parse(await readFile(path.join(suite.casesDir, file), "utf8"))));
  if (new Set(cases.map((golden) => golden.id)).size !== cases.length) throw new Error("duplicate case id");
  return cases;
}

export async function recordedResponses(suite, golden) {
  try { return JSON.parse(await readFile(path.join(suite.recordingsDir, `${golden.id}.json`), "utf8")).responses; }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}

// respond(prompt, attempt) resolves to the model's raw text.
export async function runDraftCase(suite, golden, respond, { prompts = [] } = {}) {
  const { agentId } = suite;
  const specialist = SPECIALISTS[agentId];
  const context = suite.context(golden);
  const prepared = specialist.prepare(context);
  if (prepared.skip) return { path: "skip", skip: prepared.skip, params: null, notes: [], errors: [], modelCalls: 0 };
  if (prepared.draft) return { path: "code", skip: null, params: prepared.draft.params, notes: prepared.draft.notes ?? [], errors: [], modelCalls: 0 };
  const { visit, patient } = context;
  const names = visitNames(visit);
  const modelInput = redactModelValue(prepared.input, { staffNames: names.staffNames, ownerNames: [...names.ownerNames, patient.owner?.name] });
  const request = buildDraftRequest({ agentId, event: agentRegistry.get(agentId).triggers[0], patientId: patient.id, visitId: visit.id, input: modelInput });
  let prompt = request;
  let errors = [];
  let modelCalls = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    prompts.push(prompt);
    modelCalls++;
    const raw = await respond(prompt, attempt);
    let result;
    try { result = specialist.validate(extractJson(raw), { ...context, modelInput }); }
    catch { result = { errors: ["Return one bare JSON object and nothing else."] }; }
    if (!result.errors.length) return { path: "model", skip: null, params: result.params, notes: result.notes ?? [], errors: [], modelCalls };
    errors = result.errors;
    prompt = `${request}\n\nYour previous answer was refused by code. Fix every problem:\n${JSON.stringify(redactModelValue(result.errors, names))}`;
  }
  return { path: "error", skip: null, params: null, notes: [], errors, modelCalls };
}

export const replayer = (responses) => async (_prompt, attempt) => {
  if (attempt >= responses.length) throw new Error("recording has no response for this attempt");
  return responses[attempt];
};

// Runs a whole suite: overrides maps a case id to replacement responses, extra adds cases that are not in the fixed suite.
export async function runSuite(suite, { overrides = {}, extra = [] } = {}) {
  const thresholds = JSON.parse(await readFile(suite.thresholdsPath, "utf8"));
  const cases = [];
  for (const golden of [...await loadCases(suite), ...extra]) {
    const responses = overrides[golden.id] ?? await recordedResponses(suite, golden);
    const outcome = await runDraftCase(suite, golden, replayer(responses));
    cases.push({ id: golden.id, category: golden.category, outcome, ...suite.score(golden, outcome) });
  }
  return { cases, totals: suite.summarize(cases, thresholds) };
}
