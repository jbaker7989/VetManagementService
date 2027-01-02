// #163 MA-32 end-to-end: the evaluation CLI (replay and the synthetic live path), the trusted recording CLI, and the
// admin switch and background worker over HTTP with OIDC staff. A reportless clinic cannot switch triage on; a matching
// passing live report permits it and triage drafts; a model change removes eligibility. Synthetic data, no network.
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
import { TOKENS, call, clinicEnv, machine, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { EVAL_ENV, EVAL_MODEL, passingSpecialistReport } from "./helpers/specialistEvidence.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));
const TRIAGE = { level: "soon", specialty: null, quote: "limping", reasons: "Lameness reported by the owner." };
// Credentials and any real provider configuration are removed, so nothing here can reach a paid provider.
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

async function clinic(t, env) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }] });
  await temp.store.bindClinic("north");
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const calls = [];
  const closers = [];
  const open = async (deployment) => {
    const jobs = createAgentJobs({ store: temp.store, state, approvals, workflow, roster: { list: async () => [] }, clinicId: "north", env: deployment, feeSchedule: async () => [],
      diagnostics: () => {}, runModel: async ({ agentId }) => { calls.push(agentId); return JSON.stringify(TRIAGE); } });
    const people = {};
    let base;
    for (const { id } of MEMBERS) {
      const provider = await startOidcProvider({ subject: `oidc|${id}` });
      const app = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, agentJobs: jobs, veterinarians: { list: async () => [], listSync: () => [] },
        env: { ...clinicEnv({ clinicId: "north", issuer: provider.issuer, members: MEMBERS }), ...deployment }, allowLoopbackOIDCForTests: true }));
      base ??= app.base;
      const headers = { ...await signIn(app.base, provider), "Content-Type": "application/json" };
      people[id] = async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; };
      closers.push(async () => { await app.close(); await provider.close(); });
    }
    const drain = async () => { let n = 0; while (await jobs.runOnce()) if (++n > 20) throw new Error("runaway"); };
    // An authenticated machine client (API token), not staff: the store's switch authorization refuses it first.
    people.machine = async (method, route, body) => { const r = await call(base, route, { method, headers: { ...machine(TOKENS.read), "Content-Type": "application/json" }, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; };
    return { jobs, people, drain };
  };
  t.after(async () => { await approvals.cancelAll(); for (const close of closers) await close(); await temp.close(); });
  const checkIn = async () => (await temp.store.upsertVisit({ patientId: "p-1", status: "checked-in", reasonForVisit: "limping" },
    { source: "ui", actor: { type: "staff", id: "desk-1", clinicId: "north", role: "staff" } })).id;
  return { ...temp, dataDir: path.dirname(temp.patientsPath), open, calls, checkIn, env };
}

test("#163 e2e: the triage replay and the synthetic live path run from the CLI, and neither can be recorded as evidence", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-163-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const replayFile = path.join(dir, "replay.json");
  const replay = await cli("eval.js", ["--suite", "triage", "--replay", "--report", replayFile]);
  assert.equal(replay.code, 0, replay.stdout + replay.stderr);
  assert.match(replay.stdout, /^PASS: triage \d+ cases/m);
  const replayReport = JSON.parse(await readFile(replayFile, "utf8"));
  assert.deepEqual([replayReport.suite, replayReport.mode, replayReport.model.provider], ["triage", "replay", "none"]);
  assert.ok(replayReport.cases.length >= 20);
  assert.equal(replayReport.totals.redFlagRecall, 1);

  // The scripted provider answers each model-decided case with its recorded response, through the real session path.
  const recordings = path.join(ROOT, "eval/specialists/triage/recordings");
  const cases = {};
  for (const c of replayReport.cases) {
    let responses = [];
    try { responses = JSON.parse(await readFile(path.join(recordings, `${c.id}.json`), "utf8")).responses; } catch { /* decided by code */ }
    cases[c.id] = responses.map((text) => ({ content: [{ type: "text", text }] }));
  }
  const script = path.join(dir, "synthetic.json");
  await writeFile(script, JSON.stringify({ version: 1, cases }));
  const syntheticFile = path.join(dir, "synthetic-report.json");
  const synthetic = await cli("eval.js", ["--suite", "triage", "--synthetic", script, "--report", syntheticFile]);
  assert.equal(synthetic.code, 0, synthetic.stdout + synthetic.stderr);
  const syntheticReport = JSON.parse(await readFile(syntheticFile, "utf8"));
  assert.deepEqual([syntheticReport.mode, syntheticReport.model], ["synthetic", { provider: "eval-synthetic", id: "scripted" }]);
  assert.equal(syntheticReport.totals.passed, true);

  const store = await createTempStore();
  t.after(() => store.close());
  for (const file of [replayFile, syntheticFile]) {
    const refused = await cli("eval-record.js", ["--suite", "triage", file], { VET_DATA_DIR: path.dirname(store.patientsPath) });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /passing live/);
  }
  assert.equal((await cli("eval.js", ["--suite", "triage"])).code, 1, "live mode needs a configured model");
});

test("#163 e2e: a reportless clinic cannot switch triage on; a recorded matching live report permits it; a model change removes it", async (t) => {
  const f = await clinic(t, EVAL_ENV);
  const first = await f.open(EVAL_ENV);
  const admin = first.people["admin-1"];
  const refused = await admin("PUT", "/api/agents/triage", { state: "on", reason: "evaluation" });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "evaluation_required");
  assert.equal(await f.store.getAgentState("triage"), "off");
  const denied = (await f.store.listAuditEvents({ action: "agent.switch" })).at(-1);
  assert.deepEqual([denied.outcome, denied.metadata.agentState], ["denied", "on"]);
  const view = (await admin("GET", "/api/agents")).body.agents.find((a) => a.id === "triage");
  assert.deepEqual([view.enabled, view.evaluation.eligible, view.evaluation.reason], [false, false, "evaluation_required"]);
  assert.equal((await first.people["desk-1"]("PUT", "/api/agents/triage", { state: "on", reason: "evaluation" })).status, 403);
  // Review: authorization comes before evidence, so a caller that may not switch learns nothing about evaluation status.
  const machineTry = await first.people.machine("PUT", "/api/agents/triage", { state: "on", reason: "evaluation" });
  assert.equal(machineTry.status, 403, JSON.stringify(machineTry.body));
  assert.equal(machineTry.body.evaluation, undefined);
  assert.equal(machineTry.body.code, undefined);

  const reportFile = path.join(f.directory, "triage-live.json");
  const report = await passingSpecialistReport("triage", { model: EVAL_MODEL });
  await writeFile(reportFile, JSON.stringify(report));
  const recorded = await cli("eval-record.js", ["--suite", "triage", reportFile], { VET_DATA_DIR: f.dataDir, VET_CLINIC_ID: "north" });
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.match(recorded.stdout, /Recorded triage report .* for test-provider\/test-model/);

  const on = await admin("PUT", "/api/agents/triage", { state: "on", reason: "evaluation" });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.evaluation.eligible, true);
  const visit = await f.checkIn();
  await first.drain();
  assert.deepEqual(f.calls, ["triage"]);
  assert.equal((await first.jobs.list(visit)).find((r) => r.agentId === "triage").status, "drafted");

  // The deployment's pinned model changes: the stored switch stays on, but nothing is admitted and on is refused again.
  const changed = { VET_AGENT_PROVIDER: EVAL_MODEL.provider, VET_AGENT_MODEL: "replacement-model" };
  const second = await f.open(changed);
  const after = (await second.people["admin-1"]("GET", "/api/agents")).body.agents.find((a) => a.id === "triage");
  assert.deepEqual([after.clinicState, after.enabled, after.evaluation.reason], ["on", false, "model_changed"]);
  const drifted = await f.checkIn();
  await second.drain();
  assert.deepEqual(f.calls, ["triage"], "no model call after drift");
  assert.deepEqual((await second.jobs.list(drifted)).filter((r) => r.agentId === "triage").map((r) => [r.status, r.reason]), [["skipped", "not_evaluated"]]);
  assert.equal((await second.people["desk-1"]("POST", `/api/visits/${drifted}/agent-runs`, { agentId: "triage" })).status, 409);
  await second.people["admin-1"]("PUT", "/api/agents/triage", { state: "off", reason: "evaluation" });
  assert.equal((await second.people["admin-1"]("PUT", "/api/agents/triage", { state: "on", reason: "evaluation" })).status, 409);
});

test("#163 e2e (review): eval:record checks a report against the selected clinic's active drug catalog, read-only", async (t) => {
  const { deployCatalog, readActiveCatalog } = await import("../lib/rx/catalogStore.js");
  const { installActiveCatalog, resetActiveCatalog } = await import("../lib/rx/activeCatalog.js");
  const { writeSyntheticCatalog } = await import("./helpers/catalogFixture.js");
  const temp = await createTempStore();
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-163-catalog-"));
  t.after(async () => { resetActiveCatalog(); await temp.close(); await rm(dir, { recursive: true, force: true }); });
  await temp.store.bindClinic("north");
  const files = await writeSyntheticCatalog(path.join(dir, "v1"), { catalogVersion: "2027-01" });
  await deployCatalog({ authority: temp.store.authority, dir: files, actor: { type: "system", id: "catalog", clinicId: "north", role: "service" }, gates: { minDrugs: 1 } });
  const disk = await passingSpecialistReport("triage");
  installActiveCatalog(await readActiveCatalog({ authority: temp.store.authority }));
  const active = await passingSpecialistReport("triage");
  assert.notEqual(active.behaviorSha256, disk.behaviorSha256, "the active catalog is part of the measured behaviour");
  const env = { VET_DATA_DIR: path.dirname(temp.patientsPath), VET_CLINIC_ID: "north" };
  const before = (await temp.store.listAuditEvents({})).length;
  await writeFile(path.join(dir, "disk.json"), JSON.stringify(disk));
  await writeFile(path.join(dir, "active.json"), JSON.stringify(active));
  const stale = await cli("eval-record.js", ["--suite", "triage", path.join(dir, "disk.json")], env);
  assert.equal(stale.code, 1, "a report measured on the checkout's files is not evidence for a clinic running another catalog");
  assert.match(stale.stderr, /passing live/);
  assert.equal((await temp.store.listAuditEvents({})).length, before, "checking the catalog wrote nothing");
  const recorded = await cli("eval-record.js", ["--suite", "triage", path.join(dir, "active.json")], env);
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.equal((await temp.store.listAgentMessages({ conversationId: "specialist-eval-reports" })).length, 1);
  // Live runs can select that catalog; replay and synthetic runs never open a clinic.
  assert.equal((await cli("eval.js", ["--suite", "triage", "--replay", "--clinic-catalog"], env)).code, 1);
});
