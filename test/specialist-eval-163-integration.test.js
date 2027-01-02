// #163 MA-32 integration: evidence in a real SQLite clinic store, per clinic, per model and per agent; admission of the
// worker, manual requests and the provider pool follow it. Synthetic data; model calls are counted, never sent.
import test from "node:test";
import assert from "node:assert/strict";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createAgentJobs } from "../lib/agents/jobs.js";
import { createProviderPool } from "../lib/agents/providerPool.js";
import { createTempStore } from "./helpers/app.js";
import { EVAL_ENV, EVAL_MODEL, recordEvidence, testSuites } from "./helpers/specialistEvidence.js";

const ADMIN = (clinicId) => ({ type: "staff", id: "admin-1", clinicId, role: "admin" });
const DESK = (clinicId) => ({ type: "staff", id: "desk-1", clinicId, role: "staff" });
const TRIAGE = { level: "soon", specialty: null, quote: "limping", reasons: "Lameness reported by the owner." };

async function clinic(t, clinicId, { env = EVAL_ENV, evaluation } = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }] });
  await temp.store.bindClinic(clinicId);
  const service = { type: "system", id: "agent", clinicId, role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  t.after(async () => { await approvals.cancelAll(); await temp.close(); });
  const calls = [];
  const make = (options = {}) => createAgentJobs({ store: temp.store, state, approvals, workflow, roster: { list: async () => [] }, clinicId, env, feeSchedule: async () => [],
    ...(evaluation ? { evaluation: evaluation(temp.store) } : {}), diagnostics: () => {},
    runModel: async ({ agentId }) => { calls.push(agentId); return JSON.stringify(TRIAGE); }, ...options });
  const drain = async (jobs) => { let n = 0; while (await jobs.runOnce()) if (++n > 20) throw new Error("runaway"); return n; };
  const visits = [];
  const checkIn = async () => { const visit = await temp.store.upsertVisit({ patientId: "p-1", status: "checked-in", reasonForVisit: "limping" }, { source: "ui", actor: DESK(clinicId) }); visits.push(visit.id); return visit.id; };
  const runs = async (n) => (await make().list(visits[n - 1])).filter((run) => run.agentId === "triage");
  await temp.store.setAgentState("triage", "on", { actor: ADMIN(clinicId), reason: "testing" });
  return { ...temp, clinicId, make, drain, calls, checkIn, runs, visits };
}

test("#163 integration: an enabled agent without evidence is admitted to nothing; recorded evidence admits it", async (t) => {
  const north = await clinic(t, "north");
  const jobs = north.make();
  await north.checkIn();
  await north.drain(jobs);
  assert.deepEqual(north.calls, [], "no model call without evidence");
  const [skipped] = await north.runs(1);
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.reason, "not_evaluated");
  await assert.rejects(jobs.request({ agentId: "triage", visitId: north.visits[0], actor: ADMIN("north") }), (error) => error.code === "agent_disabled");

  await recordEvidence(north.store, ["triage"], { clinicId: "north", suites: await testSuites() });
  const evaluated = north.make({ evaluation: (await import("../lib/eval/specialistReport.js")).createSpecialistGate({ store: north.store, env: EVAL_ENV }) });
  await north.checkIn();
  await north.drain(evaluated);
  assert.deepEqual(north.calls, ["triage"]);
  assert.equal((await north.runs(2))[0].status, "drafted");
});

test("#163 integration: evidence is per clinic, per model and per agent, and drift removes eligibility", async (t) => {
  const { createSpecialistGate } = await import("../lib/eval/specialistReport.js");
  const north = await clinic(t, "north");
  const south = await clinic(t, "south");
  await recordEvidence(north.store, ["triage"], { clinicId: "north", suites: await testSuites() });
  assert.equal((await createSpecialistGate({ store: north.store, env: EVAL_ENV }).status("triage")).eligible, true);
  assert.equal((await createSpecialistGate({ store: south.store, env: EVAL_ENV }).status("triage")).reason, "evaluation_required", "another clinic's evidence never counts");
  const otherModel = { VET_AGENT_PROVIDER: EVAL_MODEL.provider, VET_AGENT_MODEL: "replacement" };
  assert.equal((await createSpecialistGate({ store: north.store, env: otherModel }).status("triage")).reason, "model_changed");
  assert.equal((await createSpecialistGate({ store: north.store, env: EVAL_ENV }).status("visit-summary")).eligible, false, "evidence is for one agent");
  const drifted = createSpecialistGate({ store: north.store, env: EVAL_ENV, behaviorDigest: async () => "d".repeat(64) });
  assert.equal((await drifted.status("triage")).reason, "behavior_changed");
  // The worker of a drifted deployment: the switch is still on, the job is skipped, the model is never called.
  const jobs = north.make({ evaluation: drifted });
  await north.checkIn();
  await north.drain(jobs);
  assert.deepEqual(north.calls, []);
  assert.equal((await north.runs(1))[0].reason, "not_evaluated");
  assert.equal(await north.store.getAgentState("triage"), "on", "the clinic's decision is kept, not rewritten");
});

test("#163 integration: the default worker gate reads the store's evidence for the configured model", async (t) => {
  const north = await clinic(t, "north");
  await recordEvidence(north.store, ["triage"], { clinicId: "north", suites: await testSuites() });
  const jobs = north.make(); // no injected gate: the real one over this store and env
  await north.checkIn();
  await north.drain(jobs);
  assert.deepEqual(north.calls, ["triage"]);
  const unconfigured = await clinic(t, "east", { env: {} });
  await recordEvidence(unconfigured.store, ["triage"], { clinicId: "east", suites: await testSuites() });
  const none = unconfigured.make();
  await unconfigured.checkIn();
  await unconfigured.drain(none);
  assert.deepEqual(unconfigured.calls, [], "no configured model: nothing is eligible");
});

test("#163 integration: the provider pool serves a draft agent only on models with their own evidence, with no development fallback", async (t) => {
  const north = await clinic(t, "north");
  const env = { VET_AGENT_MODELS: "test-provider/test-model,backup-provider/backup-model" };
  const pool = () => createProviderPool({ env, store: north.store, mode: "development", eligibilityTtlMs: 0 });
  assert.deepEqual(await pool().candidates("triage"), [], "an unevaluated first model is not a development fallback for a draft agent");
  await recordEvidence(north.store, ["triage"], { clinicId: "north", suites: await testSuites() });
  assert.deepEqual((await pool().candidates("triage")).map((m) => `${m.provider}/${m.id}`), ["test-provider/test-model"], "the backup has no report, so failover never reaches it");
  await recordEvidence(north.store, ["triage"], { clinicId: "north", model: { provider: "backup-provider", id: "backup-model" }, suites: await testSuites() });
  assert.deepEqual((await pool().candidates("triage")).map((m) => `${m.provider}/${m.id}`), ["test-provider/test-model", "backup-provider/backup-model"]);
  assert.deepEqual(await pool().candidates("visit-summary"), []);
});

test("#163 integration (review): the store authorizes a switch before evidence, and refuses an unevaluated on under the same audit", async (t) => {
  const north = await clinic(t, "north");
  await north.store.setAgentState("triage", "off", { actor: ADMIN("north"), reason: "testing" });
  const missing = { eligible: false, reason: "evaluation_required" };
  const callers = [["integration", { type: "integration", id: "reader", clinicId: "north", role: "integration", scopes: ["read"] }],
    ["anonymous on a bound clinic", { type: "anonymous", id: "anonymous", clinicId: null, role: null }],
    ["staff", DESK("north")]];
  for (const [name, actor] of callers) {
    await assert.rejects(north.store.setAgentState("triage", "on", { actor, reason: "evaluation", evaluation: missing }), (error) => error.status === 403 && !error.code, name);
  }
  await assert.rejects(north.store.setAgentState("triage", "on", { actor: ADMIN("north"), reason: "evaluation", evaluation: missing }),
    (error) => error.status === 409 && error.code === "evaluation_required" && error.reason === "evaluation_required");
  assert.equal(await north.store.getAgentState("triage"), "off");
  const events = (await north.store.listAuditEvents({ action: "agent.switch" })).slice(-4);
  assert.deepEqual(events.map((e) => [e.outcome, e.metadata.agentState, e.metadata.reason ?? null]),
    [["denied", "on", null], ["denied", "on", null], ["denied", "on", null], ["denied", "on", "not_evaluated"]]);
  // off and paused never need evidence; on with evidence switches.
  await north.store.setAgentState("triage", "paused", { actor: ADMIN("north"), reason: "evaluation", evaluation: missing });
  assert.equal((await north.store.setAgentState("triage", "on", { actor: ADMIN("north"), reason: "evaluation", evaluation: { eligible: true, reason: null } })).state, "on");
});
