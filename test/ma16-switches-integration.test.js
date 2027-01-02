// #58 MA-16 integration: authenticated admin changes over HTTP, persisted in the clinic's SQLite authority, and the
// job runner's admission paths (record events, staff re-runs, the worker) all following the persisted state.
import test from "node:test";
import assert from "node:assert/strict";
import { switchClinic, staff, ANSWERS } from "./helpers/agentSwitches.js";
import { ADAPTERS, twoProcesses } from "./helpers/durableAdapters.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createAgentJobs } from "../lib/agents/jobs.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

const statuses = async (f, visitId = "v-1") => (await f.runs(visitId)).map((r) => [r.agentId, r.status, r.reason ?? null]).sort();

test("MA-16 integration: an admin sets each state with a reason; refusals change nothing and every attempt is audited", async (t) => {
  const f = await switchClinic(t, { http: true });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  const listed = async () => Object.fromEntries((await desk.send("GET", "/api/agents")).body.agents.map((a) => [a.id, a.state]));
  assert.deepEqual(await listed(), { "bill-draft": "off", "owner-reminder": "off", triage: "off", "visit-summary": "off" }, "off by default");

  assert.equal((await desk.send("PUT", "/api/agents/bill-draft", { state: "on", reason: "incident" })).status, 403);
  for (const body of [{ state: "on" }, { enabled: true }, { state: "stopped", reason: "incident" }, { state: "on", reason: "Rex bit the vet" }]) {
    assert.equal((await admin.send("PUT", "/api/agents/bill-draft", body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await admin.send("PUT", "/api/agents/clinic", { state: "on", reason: "testing" })).status, 404, "the clinic agent has no MA-16 switch");
  assert.equal((await admin.send("PUT", "/api/agents/rx-recommendation", { state: "on", reason: "testing" })).status, 404, "rx keeps its eval-gated switch");
  assert.equal((await listed())["bill-draft"], "off");

  const on = await admin.send("PUT", "/api/agents/bill-draft", { state: "on", reason: "evaluation" });
  assert.equal(on.status, 200);
  assert.deepEqual([on.body.state, on.body.clinicState, on.body.previousState], ["on", "on", "off"]);
  assert.equal((await admin.send("PUT", "/api/agents/bill-draft", { state: "paused", reason: "maintenance" })).body.state, "paused");
  assert.equal((await listed())["bill-draft"], "paused");
  assert.equal(await f.store.getAgentState("bill-draft"), "paused", "persisted in the clinic authority");

  const events = (await f.switchEvents()).map((e) => [e.outcome, e.actor.id, e.target.id, e.metadata.agentState, e.metadata.previousState ?? null, e.metadata.switchReason]);
  assert.deepEqual(events, [
    ["denied", "desk-1", "bill-draft", "on", "off", "incident"],
    ["success", "admin-1", "bill-draft", "on", "off", "evaluation"],
    ["success", "admin-1", "bill-draft", "paused", "on", "maintenance"],
  ]);
});

test("MA-16 integration: off cancels queued jobs in the switch transaction; paused holds them and new events, on resumes", async (t) => {
  const f = await switchClinic(t);
  await f.set("visit-summary", "on");
  await f.set("bill-draft", "on");
  await f.save({ id: "v-1", status: "closed" });
  assert.deepEqual(await statuses(f), [["bill-draft", "queued", null], ["visit-summary", "queued", null]]);

  const paused = await f.set("visit-summary", "paused", "incident");
  assert.equal(paused.count, 1, "one queued job held");
  await f.save({ id: "v-2", status: "closed" });
  assert.deepEqual(await statuses(f, "v-2"), [["bill-draft", "queued", null], ["visit-summary", "held", null]], "a paused agent's new event is held");
  await f.drain();
  assert.deepEqual(f.calls.sort(), ["bill-draft", "bill-draft"], "held work never reaches the model");
  assert.deepEqual((await statuses(f)).find(([id]) => id === "visit-summary"), ["visit-summary", "held", null]);

  const resumed = await f.set("visit-summary", "on", "other");
  assert.equal(resumed.count, 2);
  await f.drain();
  assert.equal(f.calls.filter((id) => id === "visit-summary").length, 2, "resumed work runs");

  await f.save({ id: "v-1", status: "in-treatment" });
  await f.save({ id: "v-1", status: "closed" });
  const before = await statuses(f);
  assert.ok(before.some(([id, status]) => id === "visit-summary" && status === "queued"));
  const off = await f.set("visit-summary", "off", "incident");
  assert.equal(off.count, 1);
  assert.ok((await f.runs("v-1")).filter((r) => r.agentId === "visit-summary").every((r) => r.status !== "queued"));
  assert.ok((await f.runs("v-1")).some((r) => r.agentId === "visit-summary" && r.status === "skipped" && r.reason === "agent_off"));
  await f.drain();
  assert.equal(f.calls.filter((id) => id === "visit-summary").length, 2, "nothing new for the switched-off agent");
  const switchEvent = (await f.switchEvents()).at(-1);
  assert.deepEqual([switchEvent.metadata.agentState, switchEvent.metadata.count], ["off", 1], "the audit counts the cancelled jobs");
});

test("MA-16 integration: an in-flight run switched off finishes and its proposal is marked from a disabled agent", async (t) => {
  const f = await switchClinic(t, { runModel: async (agentId) => { await f.set(agentId, "off", "incident"); return JSON.stringify({ reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." }); } });
  await f.set("visit-summary", "on");
  await f.save({ id: "v-1", status: "closed" });
  await f.drain();
  const [draft] = await f.drafts();
  assert.ok(draft, "the in-flight run finished and its draft is in the queue");
  assert.equal(draft.agent, "visit-summary");
  assert.equal(draft.disabledAgent, "off");
  assert.ok(draft.notes.includes("from a disabled agent"));
  assert.deepEqual((await statuses(f)).find(([id]) => id === "visit-summary"), ["visit-summary", "drafted", null], "not reported as cancelled");
  await assert.rejects(f.jobs.request({ agentId: "visit-summary", visitId: "v-1", actor: staff("desk-1", "staff") }), { status: 409, message: "agent disabled" });
});

test("MA-16 integration: paused while claimed but not started returns the job to held without using an attempt", async (t) => {
  const f = await switchClinic(t);
  await f.set("triage", "on");
  await f.save({ id: "v-1", status: "checked-in" });
  // Pause lands after the claim (the claim reads no switch) but before the run starts.
  const real = f.workflow.startRun;
  f.workflow.startRun = async (...args) => { throw new Error(`started a run: ${args.length}`); };
  const worker = f.make();
  const originalGet = f.store.getAgentState;
  let first = true;
  f.store.getAgentState = async (id) => { if (first) { first = false; await f.set("triage", "paused", "maintenance"); } return originalGet(id); };
  await worker.runOnce();
  f.store.getAgentState = originalGet;
  f.workflow.startRun = real;
  const [job] = await f.state.list("agent_jobs", { owner: "open" });
  assert.equal(job.data.status, "held");
  assert.equal(job.data.attempts, 0, "the attempt is given back");
  assert.deepEqual(f.calls, []);
  await f.set("triage", "on", "other");
  await f.drain();
  assert.deepEqual(f.calls, ["triage"]);
});

test("MA-16 integration: the kill switch overrides an on clinic setting for events, re-runs and the agent list", async (t) => {
  const f = await switchClinic(t, { http: true, killSwitch: true });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  const change = await admin.send("PUT", "/api/agents/bill-draft", { state: "on", reason: "testing" });
  assert.equal(change.status, 200, "the clinic setting is still recorded");
  assert.deepEqual([change.body.clinicState, change.body.state, change.body.cause], ["on", "off", "kill_switch"]);
  const list = (await desk.send("GET", "/api/agents")).body;
  assert.equal(list.killSwitch, true);
  assert.deepEqual(list.agents.find((a) => a.id === "bill-draft"), { ...list.agents.find((a) => a.id === "bill-draft"), state: "off", clinicState: "on", cause: "kill_switch", enabled: false });
  await f.save({ id: "v-1", status: "closed" });
  assert.deepEqual((await statuses(f)).find(([id]) => id === "bill-draft"), ["bill-draft", "skipped", "kill_switch"]);
  const rerun = await desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "bill-draft" });
  assert.equal(rerun.status, 409);
  assert.deepEqual(rerun.body, { error: "agent disabled", code: "agent_disabled", agentId: "bill-draft", state: "off" });
  assert.equal(await f.drain(), 0);
  assert.deepEqual(f.calls, []);
});

test("MA-16 integration: tenant isolation — another clinic's admin cannot switch, and one clinic's switch never touches another's jobs", async (t) => {
  const north = await switchClinic(t, { clinicId: "north" });
  const south = await switchClinic(t, { clinicId: "south" });
  await north.set("bill-draft", "on");
  await south.set("bill-draft", "on");
  await north.save({ id: "v-1", status: "closed" });
  await south.save({ id: "v-1", status: "closed" });
  await assert.rejects(north.set("bill-draft", "off", "incident", staff("admin-9", "admin", "south")));
  assert.equal(await north.store.getAgentState("bill-draft"), "on", "a south admin changed nothing in north");
  await north.set("bill-draft", "off", "incident");
  assert.equal(await south.store.getAgentState("bill-draft"), "on");
  assert.deepEqual((await statuses(south)).find(([id]) => id === "bill-draft"), ["bill-draft", "queued", null]);
  assert.equal((await south.switchEvents()).length, 1, "north's change is not in south's audit log");
});

test("MA-16 integration: every disabled state returns 409 agent disabled on the re-run API; on is accepted", async (t) => {
  const f = await switchClinic(t, { http: true });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  for (const state of ["off", "paused"]) {
    await admin.send("PUT", "/api/agents/triage", { state, reason: "testing" });
    const r = await desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "triage" });
    assert.equal(r.status, 409, state);
    assert.deepEqual(r.body, { error: "agent disabled", code: "agent_disabled", agentId: "triage", state });
  }
  await admin.send("PUT", "/api/agents/triage", { state: "on", reason: "testing" });
  assert.equal((await desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "triage" })).status, 202);
});

// Two processes over one clinic authority, on SQLite and on PostgreSQL 16 (VET_PG_TEST_URL): the switch written by one
// moves the jobs the other's worker would claim, in the same transaction, on the database's own clock.
for (const [name, factory, skip] of ADAPTERS) {
  test(`MA-16 integration (${name}): a switch in one process holds, resumes and cancels the jobs another process's worker sees`, { skip }, async (t) => {
    const { first, second } = await twoProcesses(t, factory);
    const desk = { type: "staff", id: "desk-1", clinicId: null, role: "staff" };
    const admin = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
    const patient = await first.upsertPatient({ name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }, { source: "ui", actor: desk });
    const created = await first.upsertVisit({ patientId: patient.id ?? patient.record?.id, status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }, { source: "ui", actor: desk });
    const service = { type: "system", id: "agent", clinicId: null, role: "service" };
    const state = createDurableState({ authority: second.authority });
    const workflow = createWorkflowAudit({ dataStore: second, executor: service });
    const approvals = createApprovalGate({ store: second, state, workflow, executor: service });
    const calls = [];
    const jobs = createAgentJobs({ evaluation: evidenceGate(second), store: second, state, approvals, workflow, roster: { list: async () => [] }, env: {}, feeSchedule: async () => [],
      runModel: async ({ agentId }) => { calls.push(agentId); return JSON.stringify(ANSWERS[agentId]); } });
    const visitId = created.id ?? created.record?.id;
    const summary = async () => (await jobs.list(visitId)).filter((j) => j.agentId === "visit-summary").map((j) => j.status);

    await first.setAgentState("visit-summary", "on", { actor: admin, reason: "testing" });
    await first.upsertVisit({ id: visitId, status: "closed" }, { source: "ui", actor: desk });
    assert.deepEqual(await summary(), ["queued"]);
    assert.equal((await first.setAgentState("visit-summary", "paused", { actor: admin, reason: "incident" })).count, 1);
    assert.deepEqual(await summary(), ["held"]);
    assert.equal(await jobs.runOnce(), false, "the other process's worker claims nothing held");
    assert.equal((await first.setAgentState("visit-summary", "on", { actor: admin, reason: "other" })).count, 1);
    assert.equal(await jobs.runOnce(), true);
    assert.deepEqual(calls, ["visit-summary"]);
    assert.deepEqual(await summary(), ["drafted"]);

    await first.upsertVisit({ id: visitId, status: "in-treatment" }, { source: "ui", actor: desk });
    await first.upsertVisit({ id: visitId, status: "closed" }, { source: "ui", actor: desk });
    assert.equal((await first.setAgentState("visit-summary", "off", { actor: admin, reason: "incident" })).count, 1);
    assert.equal(await jobs.runOnce(), false);
    assert.deepEqual((await summary()).sort(), ["drafted", "skipped"]);
    assert.equal(await second.getAgentState("visit-summary"), "off", "both processes read one persisted state");
    await approvals.cancelAll(); // before the fixture's own cleanup closes the authority
  });
}
