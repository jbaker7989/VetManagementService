// #57 MA-15 end-to-end: staff sign in over OIDC and use the HTTP API; a visit is closed and a follow-up booked the
// normal way (the clinic agent proposes, a staff member approves through /api/actions); the background worker drafts;
// staff read the visit's runs, re-run an agent, and see bounded failures. Real SQLite authority, scripted models,
// synthetic data. The job worker's durable state has an injected clock, so backoff needs no waiting.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createAgentJobs, startAgentWorker } from "../lib/agents/jobs.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
const DESK = { type: "staff", id: "desk-1", clinicId: "north", role: "staff" };
const FOLLOW_UP = { scheduled: true, date: "2027-01-05T15:00:00.000Z", reason: "Recheck leg" };
const ANSWERS = {
  "visit-summary": { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." },
  "owner-reminder": { message: "Hi Sam, Rex is due for his recheck on {date}." },
};
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));

async function clinic(t, { model } = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }] });
  const clock = { time: Date.now() + 60_000 }; // ahead of the commit clock that stamps queuedAt, so new jobs are due
  const now = () => clock.time;
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  // Staff sessions and the review queue run on the real clock; only the job worker's clock is moved.
  const state = createDurableState({ authority: temp.store.authority });
  const jobState = createDurableState({ authority: temp.store.authority, now });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const roster = { list: async () => [], listSync: () => [] };
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const calls = [];
  const agentJobs = createAgentJobs({ store: temp.store, state: jobState, approvals, workflow, roster, clinicId: "north", env: {}, now, diagnostics: () => {},
    runModel: async ({ agentId }) => { calls.push(agentId); return model ? model(agentId) : JSON.stringify(ANSWERS[agentId]); } });
  const people = {};
  const closers = [];
  for (const { id } of MEMBERS) {
    const provider = await startOidcProvider({ subject: `oidc|${id}` });
    const app = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, agentJobs, veterinarians: roster, env: clinicEnv({ issuer: provider.issuer, members: MEMBERS }), allowLoopbackOIDCForTests: true }));
    const headers = { ...await signIn(app.base, provider), ...JSON_HEADERS };
    const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
    people[id] = { send: async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; }, sessionId };
    closers.push(async () => { await app.close(); await provider.close(); });
  }
  const worker = startAgentWorker(agentJobs, { intervalMs: 10 });
  t.after(async () => { await worker.stop(); await approvals.cancelAll(); for (const close of closers) await close(); await temp.close(); });
  const desk = people["desk-1"];
  const queue = async () => (await desk.send("GET", `/api/actions?sessionId=${desk.sessionId}`)).body;
  const drafts = async () => (await queue()).filter((action) => action.source === "agent").sort((a, b) => a.agent.localeCompare(b.agent));
  const runs = async () => (await desk.send("GET", "/api/visits/v-1/agent-runs")).body;
  const until = async (check) => { for (let i = 0; i < 500; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out waiting"); };
  // The clinic agent's upsert_visit tool call on the desk's chat session; desk staff approve it over HTTP.
  const changeVisit = async (fields) => {
    const decided = approvals.propose(desk.sessionId, "upsert_visit", { id: "v-1", ...fields }, "chat", DESK);
    const action = await until(async () => (await queue()).find((a) => a.tool === "upsert_visit"));
    assert.equal((await desk.send("POST", `/api/actions/${action.id}/approve`, { sessionId: desk.sessionId })).status, 200);
    assert.equal((await decided).approved, true);
  };
  return { ...temp, people, desk, admin: people["admin-1"], calls, clock, drafts, runs, until, changeVisit };
}

test("end-to-end: closing a visit and booking a follow-up through staff approval drafts once per (event, agent), tagged, and Re-run supersedes (AC1, AC2, AC3, AC5)", { timeout: 60000 }, async (t) => {
  const f = await clinic(t);
  for (const id of ["visit-summary", "owner-reminder"]) assert.equal((await f.admin.send("PUT", `/api/agents/${id}`, { enabled: true })).status, 200);
  await f.changeVisit({ status: "closed", followUp: FOLLOW_UP });
  const drafts = await f.until(async () => { const d = await f.drafts(); return d.length === 2 && d; });
  assert.deepEqual(drafts.map((d) => [d.agent, d.event]), [["owner-reminder", "followup.scheduled"], ["visit-summary", "visit.closed"]]);
  const runs = await f.until(async () => { const r = await f.runs(); return r.filter((run) => run.status === "drafted").length === 2 && r; });
  assert.deepEqual(runs.map((run) => [run.agentId, run.event, run.status, run.reason ?? null]).sort(),
    [["bill-draft", "visit.closed", "skipped", "agent_off"], ["owner-reminder", "followup.scheduled", "drafted", null], ["visit-summary", "visit.closed", "drafted", null]]);
  assert.equal((await f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "bill-draft" })).status, 409, "a switched-off agent cannot be re-run");

  assert.equal((await f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" })).status, 202);
  const rerun = await f.until(async () => { const d = await f.drafts(); return d.find((a) => a.agent === "visit-summary" && a.event === "staff.requested") && d; });
  assert.deepEqual(rerun.map((d) => [d.agent, d.event]), [["owner-reminder", "followup.scheduled"], ["visit-summary", "staff.requested"]], "one current draft per agent");
  assert.equal(rerun[0].id, drafts[0].id);
  assert.deepEqual(f.calls.sort(), ["owner-reminder", "visit-summary", "visit-summary"]);
  assert.equal((await f.store.listVisits()).find((v) => v.id === "v-1").visitSummary, undefined, "nothing is saved until staff approve the draft");
});

test("end-to-end: a failing agent is retried with backoff, shows failed after three audited attempts, and Re-run recovers (AC3, AC4)", { timeout: 60000 }, async (t) => {
  let healthy = false;
  const f = await clinic(t, { model: (agentId) => { if (!healthy) throw new Error("provider down"); return JSON.stringify(ANSWERS[agentId]); } });
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { enabled: true })).status, 200);
  await f.changeVisit({ status: "closed" });
  for (let attempt = 1; attempt <= 3; attempt++) {
    await f.until(async () => (await f.runs()).some((run) => run.agentId === "visit-summary" && run.attempts === attempt && run.status !== "running"));
    f.clock.time += 10 * 60_000; // past the 1- and 5-minute backoff
  }
  const failed = await f.until(async () => (await f.runs()).find((run) => run.agentId === "visit-summary" && run.status === "failed"));
  assert.equal(failed.attempts, 3);
  const audits = (await f.store.listAuditEvents({ action: "agent.job" })).map((e) => [e.outcome, e.metadata.attempt, e.metadata.reason, e.metadata.agentEvent]);
  assert.deepEqual(audits, [1, 2, 3].map((n) => ["failure", n, "agent_error", "visit.closed"]));
  assert.deepEqual(await f.drafts(), []);

  healthy = true;
  assert.equal((await f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" })).status, 202);
  const [draft] = await f.until(async () => { const d = await f.drafts(); return d.length && d; });
  assert.deepEqual([draft.agent, draft.event], ["visit-summary", "staff.requested"]);
  assert.equal((await f.runs()).at(-1).status, "drafted");
});
