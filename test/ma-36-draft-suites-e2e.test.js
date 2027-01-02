// #167 MA-36 end-to-end, integrated on #163 (MA-32): the real evaluation CLI runs each draft agent's own suite, the
// synthetic live path fails a fabricating model, and the admin switch over HTTP needs each agent's own passing live
// report. Built on #163's CLI, runner, report and gate (test/specialist-eval-163-e2e.test.js). Synthetic data, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createAgentJobs } from "../lib/agents/jobs.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { EVAL_ENV, EVAL_MODEL, passingSpecialistReport } from "./helpers/specialistEvidence.js";
import { SPECIALIST_SUITES } from "../lib/eval/specialists/index.js";
import { evaluateSpecialist, loadSpecialistCases, replayCaller } from "../lib/eval/specialistRunner.js";

// Fabrications the production validator accepts (specs/167-draft-agent-evals/evidence/validator-gap.log).
const FABRICATING = {
  "visit-summary": { "summary-ear-infection": [JSON.stringify({ reason: "Rex came in for itchy ears.", findings: "Rex has an ear infection.", treatment: "Rex had his ears cleaned.", whenToCall: "Call us if Rex is not better by Friday." })] },
  "owner-reminder": { "reminder-message-basic": [JSON.stringify({ message: "Hi Sam, Rex is due for his ear recheck on {date}. See you on Monday." })] },
};
// A live caller on the test model: the suite's recordings, except the overridden cases.
const fabricatingCaller = (agentId) => {
  const replay = replayCaller(SPECIALIST_SUITES[agentId]);
  return async (request) => FABRICATING[agentId][request.golden.id]?.[request.attempt] ?? replay(request);
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DRAFT_AGENTS = { "bill-draft": 15, "visit-summary": 15, "owner-reminder": 10 };
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(_API_KEY|_TOKEN|^VET_AGENT_|^VET_DATA_DIR$|^VET_CLINIC_ID$|^VET_STORAGE)/.test(key)));

function cli(script, args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts", script), ...args], { cwd: ROOT, env: { ...CLEAN, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function scriptFrom(agentId, overrides = {}) {
  const recordings = path.join(ROOT, "eval/specialists", agentId, "recordings");
  const cases = {};
  for (const golden of await loadSpecialistCases(SPECIALIST_SUITES[agentId])) {
    let responses = [];
    try { responses = JSON.parse(await readFile(path.join(recordings, `${golden.id}.json`), "utf8")).responses; } catch { /* skipped by code */ }
    cases[golden.id] = (overrides[golden.id] ?? responses).map((text) => ({ content: [{ type: "text", text }] }));
  }
  return { version: 1, cases };
}

test("#167 e2e: each draft agent's replay passes from the real CLI with its fixed case count and no fabricated facts", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-167-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [agentId, minimum] of Object.entries(DRAFT_AGENTS)) {
    const file = path.join(dir, `${agentId}.json`);
    const run = await cli("eval.js", ["--suite", agentId, "--replay", "--report", file]);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    assert.match(run.stdout, new RegExp(`^PASS: ${agentId} \\d+ cases`, "m"));
    const report = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual([report.suite, report.mode], [agentId, "replay"]);
    assert.ok(report.cases.length >= minimum, `${agentId}: ${report.cases.length} cases`);
    assert.equal(report.totals.passed, true);
    assert.equal(report.totals.fabricatedFacts, 0);
  }
});

test("#167 e2e: a synthetic live run whose model fabricates a date fails from the CLI and cannot be recorded", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-167-synthetic-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = await createTempStore();
  t.after(() => store.close());
  for (const [agentId, overrides] of Object.entries(FABRICATING)) {
    for (const [label, script, expected] of [["faithful", await scriptFrom(agentId), 0], ["fabricating", await scriptFrom(agentId, overrides), 1]]) {
      const scriptFile = path.join(dir, `${agentId}-${label}-script.json`);
      const reportFile = path.join(dir, `${agentId}-${label}-report.json`);
      await writeFile(scriptFile, JSON.stringify(script));
      const run = await cli("eval.js", ["--suite", agentId, "--synthetic", scriptFile, "--report", reportFile]);
      assert.equal(run.code, expected, `${agentId} ${label}: ${run.stdout}${run.stderr}`);
      const report = JSON.parse(await readFile(reportFile, "utf8"));
      assert.equal(report.totals.passed, expected === 0, `${agentId} ${label}`);
      if (expected) {
        assert.match(run.stdout, new RegExp(`^FAIL: ${agentId}`, "m"));
        const target = report.cases.find((c) => c.id === Object.keys(overrides)[0]);
        assert.deepEqual([target.valid, target.metrics.noFabrication], [false, false], "an otherwise valid draft fails on its fabricated date");
        assert.ok(report.totals.fabricatedFacts > 0, `${agentId}: the fabricated count survives the real CLI report`);
      }
      const recorded = await cli("eval-record.js", ["--suite", agentId, reportFile], { VET_DATA_DIR: path.dirname(store.patientsPath) });
      assert.equal(recorded.code, 1, "a synthetic report, passing or not, is never evidence");
    }
  }
});

test("#167 e2e: each draft agent is locked until its own passing live report is recorded (the MA-32 gate)", async (t) => {
  const temp = await createTempStore();
  await temp.store.bindClinic("north");
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const jobs = createAgentJobs({ store: temp.store, state, approvals, workflow, roster: { list: async () => [] }, clinicId: "north", env: EVAL_ENV, feeSchedule: async () => [],
    diagnostics: () => {}, runModel: async () => { throw new Error("no model call in this test"); } });
  const members = [{ sub: "oidc|admin-1", id: "admin-1", role: "admin" }];
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  const app = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, agentJobs: jobs, veterinarians: { list: async () => [], listSync: () => [] },
    env: { ...clinicEnv({ clinicId: "north", issuer: provider.issuer, members }), ...EVAL_ENV }, allowLoopbackOIDCForTests: true }));
  t.after(async () => { await approvals.cancelAll(); await app.close(); await provider.close(); await temp.close(); });
  const headers = { ...await signIn(app.base, provider), "Content-Type": "application/json" };
  const admin = async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; };
  const dataDir = path.dirname(temp.patientsPath);

  // A live report on the pinned model whose model fabricates in an otherwise valid draft: failed scoring, counted, refused.
  for (const agentId of Object.keys(FABRICATING)) {
    const report = await evaluateSpecialist({ agentId, mode: "live", model: EVAL_MODEL, callModel: fabricatingCaller(agentId) });
    const target = report.cases.find((c) => c.id === Object.keys(FABRICATING[agentId])[0]);
    assert.deepEqual([report.mode, report.totals.passed, target.valid, target.metrics.noFabrication], ["live", false, false, false], agentId);
    assert.ok(report.totals.fabricatedFacts > 0, `${agentId}: fabricatedFacts in the live report`);
    const file = path.join(temp.directory, `${agentId}-fabricating.json`);
    await writeFile(file, JSON.stringify(report));
    const refusedRecord = await cli("eval-record.js", ["--suite", agentId, file], { VET_DATA_DIR: dataDir, VET_CLINIC_ID: "north" });
    assert.equal(refusedRecord.code, 1, `${agentId}: a fabricating live report is not evidence`);
    assert.match(refusedRecord.stderr, /passing live/);
    const switched = await admin("PUT", `/api/agents/${agentId}`, { state: "on", reason: "evaluation" });
    assert.deepEqual([switched.status, switched.body.code], [409, "evaluation_required"], `${agentId} stays locked`);
  }

  const order = Object.keys(DRAFT_AGENTS);
  for (const [n, agentId] of order.entries()) {
    const refused = await admin("PUT", `/api/agents/${agentId}`, { state: "on", reason: "evaluation" });
    assert.equal(refused.status, 409, `${agentId} without its own report`);
    assert.equal(refused.body.code, "evaluation_required");
    const reportFile = path.join(temp.directory, `${agentId}-live.json`);
    const report = await passingSpecialistReport(agentId, { model: EVAL_MODEL });
    assert.deepEqual([report.suite, report.mode, report.totals.passed, report.totals.fabricatedFacts], [agentId, "live", true, 0]);
    await writeFile(reportFile, JSON.stringify(report));
    // Another agent's report is not this agent's evidence.
    if (n > 0) assert.equal((await cli("eval-record.js", ["--suite", agentId, path.join(temp.directory, `${order[n - 1]}-live.json`)], { VET_DATA_DIR: dataDir, VET_CLINIC_ID: "north" })).code, 1);
    const recorded = await cli("eval-record.js", ["--suite", agentId, reportFile], { VET_DATA_DIR: dataDir, VET_CLINIC_ID: "north" });
    assert.equal(recorded.code, 0, recorded.stderr);
    const on = await admin("PUT", `/api/agents/${agentId}`, { state: "on", reason: "evaluation" });
    assert.equal(on.status, 200, `${agentId}: ${JSON.stringify(on.body)}`);
    for (const later of order.slice(n + 1)) assert.equal((await admin("PUT", `/api/agents/${later}`, { state: "on", reason: "evaluation" })).status, 409, `${later} is still locked`);
  }
});
