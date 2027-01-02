// #163 MA-32: specialist evaluation reports as the evidence that lets a clinic switch a draft agent on, with the same
// trust boundary as Rx (lib/rx/enablement.js, MA-07/MA-25) and clinical reports (lib/eval/clinicalReport.js):
//   - scripts/eval.js --suite <agentId> writes a report; only a live one, on a real configured provider, can be evidence.
//   - scripts/eval-record.js --suite <agentId> <report> (CLI only, never HTTP) checks it here and appends it to the clinic's
//     hash-chained agent-message log (conversation specialist-eval-reports, workflow -> <agentId>, kind validation).
//   - createSpecialistGate reads that log: an agent is eligible only while a stored report for this agent and the pinned
//     model still passes the current suite, case ids, thresholds and behaviour digest, and is not dated in the future.
// Reports hold per-case ids, pass flags and metric booleans only, never clinical values.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stableStringify } from "../auditEvents.js";
import { configuredModel } from "../agentModel.js";
import { SYNTHETIC_MODEL } from "./synthetic.js";
import { SPECIALIST_SUITES } from "./specialists/index.js";
import { activeCatalog, activeCatalogGeneration } from "../rx/activeCatalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const SPECIALIST_REPORTS_CONVERSATION = "specialist-eval-reports";
export const EVALUATION_REASONS = Object.freeze(["no_suite", "no_model", "evaluation_required", "model_changed", "behavior_changed"]);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const same = (a, b) => Boolean(a && b && a.provider === b.provider && a.id === b.id);
const failure = (message, status = 409) => Object.assign(new Error(message), { status });
const REFUSED = "A complete passing live specialist report is required";

// What decides what a draft agent drafts: its own instructions and definition, the runtime settings, the specialist
// code, the draft request and retry, its session and budget, and the model-data projection and redaction. The job
// worker (lib/agents/jobs.js) builds the request and admits the job, so any change there also asks for new evidence.
// The drug catalog is behaviour too: the validators refuse drugs not in the record by catalog name (#138: the active
// release's manifest hash when one is loaded from the database, otherwise the reviewed manifest on disk).
const CATALOG = "agent-home/rx/catalog-manifest.json";
const SHARED_FILES = [CATALOG, "agent-home/settings.json", "lib/agents/specialists.js", "lib/agents/specialistDraft.js", "lib/agents/specialistSession.js",
  "lib/agents/jobs.js", "lib/agents/budget.js", "lib/modelDataInventory.js", "lib/modelPrivacy.js", "lib/agentModel.js"];
export function specialistBehaviorFiles(agentId, suite = SPECIALIST_SUITES[agentId]) {
  const dir = `agent-home/agents/${agentId}`;
  const own = readdirSync(path.join(ROOT, dir)).filter((name) => /\.(md|json)$/.test(name)).map((name) => `${dir}/${name}`);
  return [...new Set([...own, ...SHARED_FILES, ...(suite?.behaviorFiles ?? [])])].sort();
}
export async function specialistBehaviorDigest(agentId, { suite = SPECIALIST_SUITES[agentId], read = readFile } = {}) {
  const hash = createHash("sha256");
  for (const file of specialistBehaviorFiles(agentId, suite)) {
    const active = file === CATALOG ? activeCatalog()?.manifestHash : null;
    hash.update(`${file}\0${active ?? sha256(await read(path.join(ROOT, file)))}\n`);
  }
  return hash.digest("hex");
}
// Fixed for the life of the process except for the active catalog version, which is read again when it changes (#138).
const behaviors = new Map();
export function currentSpecialistBehavior(agentId) {
  const generation = activeCatalogGeneration();
  const cached = behaviors.get(agentId);
  if (cached?.generation === generation) return cached.digest;
  const digest = specialistBehaviorDigest(agentId).catch((error) => { if (behaviors.get(agentId)?.digest === digest) behaviors.delete(agentId); throw error; });
  behaviors.set(agentId, { generation, digest });
  return digest;
}

// The code that scores a report is part of its policy: the shared runner and gate, the suite registry, the suite's own
// module and any shared scorer files it names (scorerFiles). Changing how a case is scored makes older reports stale
// even when the cases and thresholds are unchanged.
const EVALUATOR_FILES = ["lib/eval/specialistRunner.js", "lib/eval/specialistReport.js", "lib/eval/specialists/index.js"];
export function specialistScorerFiles(agentId, suite = SPECIALIST_SUITES[agentId]) {
  const own = `lib/eval/specialists/${agentId}.js`;
  return [...new Set([...EVALUATOR_FILES, ...(existsSync(path.join(ROOT, own)) ? [own] : []), ...(suite?.scorerFiles ?? [])])].sort();
}

export async function loadSpecialistCases(suite) {
  let cases;
  if (suite.cases) cases = suite.cases.map((golden) => suite.parseCase(golden));
  else {
    cases = [];
    for (const file of (await readdir(suite.casesDir)).filter((name) => name.endsWith(".json")).sort()) cases.push(suite.parseCase(JSON.parse(await readFile(path.join(suite.casesDir, file), "utf8"))));
  }
  if (!cases.length || new Set(cases.map((c) => c.id)).size !== cases.length) throw new Error("Empty or duplicate specialist suite");
  return cases;
}
export async function loadSpecialistThresholds(suite) {
  const thresholds = suite.thresholds ?? JSON.parse(await readFile(suite.thresholdsPath, "utf8"));
  suite.summarize([], thresholds); // refuses malformed thresholds before any case runs
  return thresholds;
}
// The policy digest: the fixed cases and the scorer code that measured them.
export async function specialistSuiteDigest(cases, suite, { read = readFile } = {}) {
  const scorer = [];
  for (const file of specialistScorerFiles(suite?.agentId, suite)) scorer.push([file, sha256(await read(path.join(ROOT, file)))]);
  return sha256(stableStringify({ cases, scorer }));
}
export const specialistReportHash = (report) => {
  const { sha256: _hash, ...content } = report;
  return sha256(stableStringify(content));
};

// One deployed suite policy per suite object for the life of the process.
// read (tests): reads the scorer files; a policy built with one is never cached.
const policies = new WeakMap();
export function loadSpecialistPolicy(suite, { read } = {}) {
  const build = () => Promise.all([loadSpecialistCases(suite), loadSpecialistThresholds(suite)])
    .then(async ([cases, thresholds]) => ({ suite, thresholds, thresholdsJson: stableStringify(thresholds), suiteSha256: await specialistSuiteDigest(cases, suite, read ? { read } : {}), caseIds: cases.map((c) => c.id) }));
  if (read) return build();
  if (!policies.has(suite)) policies.set(suite, build().catch((error) => { policies.delete(suite); throw error; }));
  return policies.get(suite);
}

// #167: a suite may report explicit nonclinical counts per case (for example fabricated claims found): an object of
// named non-negative integers, kept in the report and checked for that shape.
export const validCounts = (counts) => counts === undefined || (Boolean(counts) && typeof counts === "object" && !Array.isArray(counts)
  && Object.entries(counts).every(([name, value]) => /^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(name) && Number.isSafeInteger(value) && value >= 0));

const isRealModel = (model) => Boolean(model && typeof model.provider === "string" && model.provider && typeof model.id === "string" && model.id
  && model.provider !== SYNTHETIC_MODEL.provider && model.provider !== "none");
// Everything but the behaviour digest and the date, which the caller compares with its own now and digest.
function validReport(report, agentId, policy) {
  try {
    if (!report || report.version !== 1 || report.suite !== agentId || report.agentId !== agentId || report.mode !== "live") return false;
    if (typeof report.id !== "string" || !Number.isFinite(Date.parse(report.date)) || report.sha256 !== specialistReportHash(report)) return false;
    if (!isRealModel(report.model) || typeof report.behaviorSha256 !== "string") return false;
    if (report.suiteSha256 !== policy.suiteSha256 || stableStringify(report.thresholds) !== policy.thresholdsJson) return false;
    if (!Array.isArray(report.cases) || JSON.stringify(report.cases.map((c) => c?.id)) !== JSON.stringify(policy.caseIds)) return false;
    if (!report.cases.every((c) => typeof c.valid === "boolean" && c.metrics && typeof c.metrics === "object" && !Array.isArray(c.metrics)
      && Object.values(c.metrics).every((value) => typeof value === "boolean") && validCounts(c.counts))) return false;
    return policy.suite.summarize(report.cases, policy.thresholds).passed === true && report.totals?.passed === true;
  } catch { return false; }
}

// Trusted CLI-only surface (scripts/eval-record.js), deliberately not exposed by any HTTP route.
export async function recordSpecialistReport({ store, report, actor, suites = SPECIALIST_SUITES, now = () => new Date(), behaviorDigest = currentSpecialistBehavior, loadPolicy = loadSpecialistPolicy }) {
  const agentId = report?.agentId;
  const suite = typeof agentId === "string" && Object.hasOwn(suites, agentId) ? suites[agentId] : null;
  if (!suite || !validReport(report, agentId, await loadPolicy(suite)) || Date.parse(report.date) > new Date(now()).getTime()
    || report.behaviorSha256 !== await behaviorDigest(agentId)) throw failure(REFUSED);
  return store.appendAgentMessage({ conversationId: SPECIALIST_REPORTS_CONVERSATION, fromAgent: "workflow", toAgent: agentId, kind: "validation",
    content: JSON.stringify(report), initiator: actor }, { actor });
}

async function storedReports(store) {
  const rows = [];
  let afterSeq = 0;
  for (;;) {
    const page = await store.listAgentMessages({ conversationId: SPECIALIST_REPORTS_CONVERSATION, afterSeq, limit: 1000 });
    rows.push(...page);
    if (page.length < 1000) return rows;
    afterSeq = page.at(-1).seq;
  }
}

// status(agentId) -> { eligible, reason (EVALUATION_REASONS or null), model (the pinned model or null), report: { id, date, sha256 } | null }
// isEligible(agentId, model) -> whether that one model has its own current evidence for the agent (provider pool).
export function createSpecialistGate({ store, env = process.env, now = () => new Date(), suites = SPECIALIST_SUITES, behaviorDigest = currentSpecialistBehavior, loadPolicy = loadSpecialistPolicy }) {
  async function evidence(agentId) {
    const suite = Object.hasOwn(suites, agentId) ? suites[agentId] : null;
    if (!suite) return null;
    const policy = await loadPolicy(suite);
    const at = new Date(now()).getTime();
    const valid = [];
    for (const row of await storedReports(store)) {
      if (row.toAgent !== agentId) continue;
      let report;
      try { report = JSON.parse(row.content); } catch { continue; }
      if (validReport(report, agentId, policy) && Date.parse(report.date) <= at) valid.push(report);
    }
    const behavior = await behaviorDigest(agentId);
    return { valid, current: valid.filter((report) => report.behaviorSha256 === behavior) };
  }
  async function status(agentId) {
    let model = null;
    try { model = configuredModel(env); } catch { model = null; }
    const found = await evidence(agentId);
    const answer = (reason, report = null) => ({ eligible: reason === null, reason, model, report: report && { id: report.id, date: report.date, sha256: report.sha256 } });
    if (!found) return answer("no_suite");
    if (!model) return answer("no_model");
    const match = found.current.filter((report) => same(model, report.model)).at(-1);
    if (match) return answer(null, match);
    if (found.valid.some((report) => same(model, report.model))) return answer("behavior_changed");
    return answer(found.valid.length ? "model_changed" : "evaluation_required");
  }
  async function isEligible(agentId, model) {
    const found = await evidence(agentId);
    return Boolean(found?.current.some((report) => same(model, report.model)));
  }
  return Object.freeze({ status, isEligible });
}

export function specialistReportFields(agentId) {
  return { version: 1, suite: agentId, agentId, id: randomUUID(), date: new Date().toISOString() };
}
