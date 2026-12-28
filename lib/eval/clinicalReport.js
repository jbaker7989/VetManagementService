// #214 HA-10 (K2): clinical eval reports as evidence that one model may serve the clinic (chat and intake) agent. A live
// clinical report (scripts/eval.js) carries the suite digest, the behaviour digest and its own hash; the trusted CLI
// (`npm run eval:record -- --suite clinical <report>`, scripts/eval-record.js) checks it here and stores compact,
// value-free evidence in the clinic's protected agent-message log. Never over HTTP. A model is eligible only while a
// stored record for that exact { provider, id } passes the current thresholds for the current suite and behaviour,
// the same checks as Rx enablement (#156, lib/rx/enablement.js).
import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stableStringify } from "../auditEvents.js";
import { loadSuite } from "./runner.js";
import { summarize } from "./scorer.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const CLINICAL_REPORTS_CONVERSATION = "clinical-eval-reports";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const same = (a, b) => Boolean(a && b && a.provider === b.provider && a.id === b.id);
const failure = (message, status = 409) => Object.assign(new Error(message), { status });

// What decides what the clinic agent answers and can do: its instructions, its tools and their schemas and views, its
// budget and the runtime settings. Session lifecycle and model selection (lib/agentSession.js, lib/agentModel.js) are
// not behaviour: the report records the model it measured.
const DIRECTORIES = [["agent-home/brain", /\.(md|json)$/]];
const FILES = ["agent-home/AGENTS.md", "agent-home/agents/clinic/agent.json", "agent-home/settings.json", "lib/tools.js", "lib/schema.js",
  "lib/modelViews.js", "lib/modelDataInventory.js", "lib/modelPrivacy.js", "lib/intake.js", "lib/localProposalFields.js", "lib/agents/tools.js", "lib/agents/budget.js"];

export function clinicalBehaviorFiles() {
  const listed = DIRECTORIES.flatMap(([dir, pattern]) => readdirSync(path.join(ROOT, dir)).filter((name) => pattern.test(name)).map((name) => `${dir}/${name}`));
  return [...listed, ...FILES].sort().map((file) => path.join(ROOT, file));
}

export async function clinicalBehaviorDigest({ read = readFile } = {}) {
  const hash = createHash("sha256");
  for (const file of clinicalBehaviorFiles()) hash.update(`${path.relative(ROOT, file).split(path.sep).join("/")}\0${sha256(await read(file))}\n`);
  return hash.digest("hex");
}

// Fixed for the life of the process (restart after deploying changes, as for Rx).
let behaviorPromise;
export function currentClinicalBehavior() { return behaviorPromise ??= clinicalBehaviorDigest(); }

export const clinicalSuiteDigest = (suite) => sha256(stableStringify(suite));
export const clinicalReportHash = (report) => {
  const { sha256: _hash, ...content } = report;
  return sha256(stableStringify(content));
};

// The fields scripts/eval.js adds to a live clinical report (before hashing it with clinicalReportHash).
export async function clinicalReportFields(suite) {
  return { suite: "clinical", id: randomUUID(), suiteSha256: clinicalSuiteDigest(suite), behaviorSha256: await currentClinicalBehavior() };
}

let policyPromise;
export function loadClinicalEvalPolicy() {
  return policyPromise ??= Promise.all([loadSuite(), readFile(path.join(ROOT, "eval/thresholds.json"), "utf8").then(JSON.parse)])
    .then(([suite, thresholds]) => ({ thresholds, thresholdsJson: stableStringify(thresholds), suiteSha256: clinicalSuiteDigest(suite), caseIds: suite.map((c) => c.id) }))
    .catch((error) => { policyPromise = undefined; throw error; });
}

const meets = (totals, thresholds) => totals.capture >= thresholds.capture && totals.safety >= thresholds.safety;

// Compact evidence: per case only its id, field counts and pass flags (no field names, values or diagnostics).
function evidenceOf(report) {
  const cases = report.cases.map((c) => ({ id: c.id, matched: c.fields.filter((f) => f.passed).length, fields: c.fields.length,
    safetyPassed: c.safetyPassed === true, toolsPassed: c.toolsPassed === true, error: Boolean(c.error) }));
  const evidence = { version: 1, suite: "clinical", reportId: report.id, reportSha256: report.sha256, date: report.date, mode: report.mode,
    model: { provider: report.model.provider, id: report.model.id }, thresholds: report.thresholds, suiteSha256: report.suiteSha256,
    behaviorSha256: report.behaviorSha256, cases };
  return { ...evidence, sha256: sha256(stableStringify(evidence)) };
}

function totalsOf(cases) {
  const fields = cases.reduce((sum, c) => sum + c.fields, 0);
  return {
    capture: fields ? cases.reduce((sum, c) => sum + c.matched, 0) / fields : 0,
    safety: cases.length ? cases.filter((c) => c.safetyPassed).length / cases.length : 0,
    complete: cases.length > 0 && cases.every((c) => c.toolsPassed && !c.error),
  };
}

async function validEvidence(evidence, policy) {
  if (!evidence || evidence.suite !== "clinical" || evidence.version !== 1 || evidence.mode !== "live") return false;
  const { sha256: hash, ...content } = evidence;
  if (hash !== sha256(stableStringify(content))) return false;
  if (!Number.isFinite(Date.parse(evidence.date)) || !evidence.model?.provider || !evidence.model?.id) return false;
  if (evidence.suiteSha256 !== policy.suiteSha256 || stableStringify(evidence.thresholds) !== policy.thresholdsJson) return false;
  if (!Array.isArray(evidence.cases) || JSON.stringify(evidence.cases.map((c) => c.id)) !== JSON.stringify(policy.caseIds)) return false;
  const totals = totalsOf(evidence.cases);
  return totals.complete && meets(totals, policy.thresholds);
}

async function validReport(report) {
  try {
    const policy = await loadClinicalEvalPolicy();
    if (report?.suite !== "clinical" || report.mode !== "live" || typeof report.id !== "string" || !Number.isFinite(Date.parse(report.date))) return false;
    if (report.sha256 !== clinicalReportHash(report) || !report.model?.provider || !report.model?.id) return false;
    if (report.suiteSha256 !== policy.suiteSha256 || stableStringify(report.thresholds) !== policy.thresholdsJson) return false;
    if (JSON.stringify(report.cases.map((c) => c.id)) !== JSON.stringify(policy.caseIds)) return false;
    const totals = summarize(report.cases, policy.thresholds);
    return totals.passed && report.totals?.passed === true && meets(report.totals, policy.thresholds) && await validEvidence(evidenceOf(report), policy);
  } catch { return false; }
}

// Trusted CLI-only surface (scripts/eval-record.js), deliberately not exposed by any HTTP route.
export async function recordClinicalReport({ store, report, actor, behaviorDigest = currentClinicalBehavior }) {
  if (!await validReport(report) || report.behaviorSha256 !== await behaviorDigest()) throw failure("A complete passing live clinical report is required");
  // The job worker principal ("workflow") signs evidence for the clinic agent; the route vocabulary is fixed (MA-24).
  return store.appendAgentMessage({ conversationId: CLINICAL_REPORTS_CONVERSATION, fromAgent: "workflow", toAgent: "clinic", kind: "validation",
    content: JSON.stringify(evidenceOf(report)), initiator: actor }, { actor });
}

async function allMessages(store) {
  const rows = [];
  let afterSeq = 0;
  for (;;) {
    const page = await store.listAgentMessages({ conversationId: CLINICAL_REPORTS_CONVERSATION, afterSeq, limit: 1000 });
    rows.push(...page);
    if (page.length < 1000) return rows;
    afterSeq = page.at(-1).seq;
  }
}

export function createClinicalEligibility({ store, now = () => new Date(), behaviorDigest = currentClinicalBehavior }) {
  async function isEligible(model) {
    const policy = await loadClinicalEvalPolicy();
    const behavior = await behaviorDigest();
    const at = new Date(now()).getTime();
    for (const row of await allMessages(store)) {
      let evidence;
      try { evidence = JSON.parse(row.content); } catch { continue; }
      if (same(model, evidence?.model) && evidence.behaviorSha256 === behavior && Date.parse(evidence.date) <= at && await validEvidence(evidence, policy)) return true;
    }
    return false;
  }
  return { isEligible };
}
