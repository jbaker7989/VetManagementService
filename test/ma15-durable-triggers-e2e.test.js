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
import { attemptRequestId, createAgentJobs, startAgentWorker } from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { PROVIDER_UNAVAILABLE } from "../lib/agents/providerOutage.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, machine, serve, signIn, TOKENS } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { overlappingReruns } from "./helpers/rerunBarrier.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
const DESK = { type: "staff", id: "desk-1", clinicId: "north", role: "staff" };
const FOLLOW_UP = { scheduled: true, date: "2027-01-05T15:00:00.000Z", reason: "Recheck leg" };
const ANSWERS = {
  "visit-summary": { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." },
  "owner-reminder": { message: "Hi Sam, Rex is due for his recheck on {date}." },
};
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));

// startWorker: false leaves the background worker to the test (worker()); wrapJobStore changes only what the server's
// job runner writes through (a fault seam).
async function clinic(t, { model, startWorker = true, wrapJobStore = (store) => store, env = {} } = {}) {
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
  const runModel = async ({ agentId }) => { calls.push(agentId); return model ? model(agentId) : JSON.stringify(ANSWERS[agentId]); };
  const agentJobs = createAgentJobs({ evaluation: evidenceGate(temp.store), store: wrapJobStore(temp.store), state: jobState, approvals, workflow, roster, clinicId: "north", env, now, diagnostics: () => {},
    runModel });
  const people = {};
  const closers = [];
  for (const { id } of MEMBERS) {
    const provider = await startOidcProvider({ subject: `oidc|${id}` });
    const app = await serve(createApp({ specialistGate: evidenceGate(temp.store), dataStore: temp.store, state, approvals, workflow, agentJobs, veterinarians: roster, env: { ...clinicEnv({ issuer: provider.issuer, members: MEMBERS }), ...env }, allowLoopbackOIDCForTests: true }));
    const headers = { ...await signIn(app.base, provider), ...JSON_HEADERS };
    const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
    people[id] = { base: app.base, send: async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; }, sessionId };
    closers.push(async () => { await app.close(); await provider.close(); });
  }
  const workers = [];
  const worker = (jobs = agentJobs) => {
    const background = startAgentWorker(jobs, { intervalMs: 10 });
    workers.push(background);
    return background;
  };
  if (startWorker) worker();
  t.after(async () => { for (const each of workers) await each.stop(); await approvals.cancelAll(); for (const close of closers) await close(); await temp.close(); });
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
  return { ...temp, people, desk, admin: people["admin-1"], calls, clock, drafts, runs, until, changeVisit, worker, runModel, now, jobState, state, workflow, roster, service };
}

test("end-to-end (#258 AC2, AC3): overlapping authenticated Re-runs share a job across worker completion", { timeout: 20000 }, async (t) => {
  const barrier = overlappingReruns();
  let healthy = false;
  const f = await clinic(t, { wrapJobStore: barrier.wrap, model: (agentId) => {
    if (!healthy) throw new Error("synthetic provider error");
    return JSON.stringify(ANSWERS[agentId]);
  } });
  const path = "/api/visits/v-1/agent-runs";
  const click = (client = f.desk) => client.send("POST", path, { agentId: "visit-summary" });
  const drafted = (id) => f.until(async () => (await f.runs()).find((run) => run.id === id && run.status === "drafted"));
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  await f.changeVisit({ status: "closed" });
  const waiting = await f.until(async () => (await f.runs()).find((run) =>
    run.agentId === "visit-summary" && run.attempts === 1 && run.status === "queued"));
  assert.ok((await f.jobState.get(JOBS_TABLE, waiting.id)).data.nextAt > f.clock.time);
  healthy = true;
  const requests = [click(), click()];
  try {
    assert.equal(await Promise.race([barrier.bothAtWriter, ...requests]), undefined);
    const first = await Promise.race(requests);
    assert.deepEqual([first.status, first.body.id], [202, waiting.id]);
    assert.equal((await drafted(waiting.id)).attempts, 2);
    // The second POST is already in flight. Cross the two-second window before it can enter the writer.
    f.clock.time += 2_000;
  } finally {
    barrier.release();
  }
  const replies = await Promise.all(requests);
  const accepted = replies.map(({ status, body }) => [status, body.id]);
  t.diagnostic("Overlapping POST results after worker completion: " + JSON.stringify(accepted));
  assert.deepEqual(accepted, [[202, waiting.id], [202, waiting.id]]);
  assert.deepEqual((await f.runs()).filter(({ agentId }) => agentId === "visit-summary").map(({ id }) => id), [waiting.id]);
  assert.deepEqual(f.calls, ["visit-summary", "visit-summary"], "one failed attempt and its successful retry");
  assert.equal((await f.drafts()).length, 1);
  const audits = await f.store.listAuditEvents({ action: "agent.job_requested" });
  assert.deepEqual(audits.map(({ actor, outcome }) => [actor.id, outcome]), [["desk-1", "success"], ["desk-1", "success"]]);
  assert.equal(new Set(audits.map(({ requestId }) => requestId)).size, 2);

  const later = await click();
  assert.equal(later.status, 202);
  assert.notEqual(later.body.id, waiting.id, "the same sign-in can deliberately Re-run at the expiry boundary");
  await drafted(later.body.id);

  const independent = await click(f.admin);
  assert.equal(independent.status, 202);
  assert.notEqual(independent.body.id, later.body.id, "another actor can Re-run within the first actor's new window");
  await drafted(independent.body.id);
  assert.equal((await f.drafts()).length, 1, "intentional replacement keeps one pending draft");
});

test("end-to-end (#258 AC2, AC3): clinic Off committed at the staff request audit boundary wins", { timeout: 60000 }, async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await clinic(t, { startWorker: false, wrapJobStore: (store) => ({ ...store, async appendAuditEvent(input, options) {
    if (input.action === "agent.job_requested") {
      entered.resolve();
      await release.promise;
    }
    return store.appendAuditEvent(input, options);
  } }) });
  const set = (state) => f.admin.send("PUT", "/api/agents/visit-summary", { state, reason: "testing" });
  assert.equal((await set("on")).status, 200);
  const pending = f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" });
  try {
    assert.equal(await Promise.race([entered.promise, pending]), undefined, "the POST reaches its request audit");
    assert.equal((await set("off")).status, 200, "Off commits before the staff POST continues");
  } finally {
    release.resolve();
  }
  const reply = await pending;
  const open = await f.jobState.list(JOBS_TABLE, { owner: "open" });
  const accepted = await f.store.listAuditEvents({ action: "agent.job_requested" });
  assert.deepEqual([reply.status, reply.body.state, open.length, accepted.length], [409, "off", 0, 0]);
  assert.deepEqual(await f.runs(), []);
  assert.deepEqual((await f.store.listAuditEvents({ action: "agent.switch" })).map((event) => [event.metadata.agentState, event.metadata.count]), [["on", 0], ["off", 0]]);
  assert.deepEqual(f.calls, []);
});

test("end-to-end (#258 AC1–AC3): duplicate staff clicks advance a deferred Re-run and replace its prior draft", { timeout: 60000 }, async (t) => {
  let available = true;
  const f = await clinic(t, { startWorker: false, model: (agentId) => {
    if (!available) throw Object.assign(new Error("fixture provider unavailable"), { code: PROVIDER_UNAVAILABLE });
    return JSON.stringify(ANSWERS[agentId]);
  } });
  const set = (state) => f.admin.send("PUT", "/api/agents/visit-summary", { state, reason: "testing" });
  const request = () => f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" });
  assert.equal((await set("on")).status, 200);
  await f.changeVisit({ status: "closed" });
  const worker = f.worker();
  await f.until(async () => (await f.runs()).some((run) => run.agentId === "visit-summary" && run.status === "drafted"));
  const [prior] = await f.drafts();
  available = false;
  const first = await request();
  assert.equal(first.status, 202);
  const id = first.body.id;
  await f.until(async () => (await f.runs()).some((run) => run.id === id && run.status === "deferred"));
  await worker.stop();
  const deadline = (await f.jobState.get(JOBS_TABLE, id)).data.nextAt;
  assert.ok(deadline > f.clock.time);
  assert.equal((await set("paused")).status, 200);
  assert.deepEqual(await request(), { status: 409, body: { error: "agent disabled", code: "agent_disabled", agentId: "visit-summary", state: "paused" } });
  assert.equal((await set("on")).status, 200);
  assert.equal((await f.jobState.get(JOBS_TABLE, id)).data.nextAt, deadline);
  available = true;
  f.clock.time += 2_000; // A new deliberate click, still well inside the original provider deferral.
  const clicks = await Promise.all([request(), request()]);
  assert.deepEqual(clicks.map((r) => [r.status, r.body.id]), [[202, id], [202, id]]);
  assert.ok((await f.jobState.get(JOBS_TABLE, id)).data.nextAt <= f.clock.time && f.clock.time < deadline, "the deferred job is due before its old deadline");
  f.worker();
  await f.until(async () => (await f.runs()).some((run) => run.id === id && run.status === "drafted"));
  const [replacement] = await f.drafts();
  assert.notEqual(replacement.id, prior.id);
  assert.deepEqual((await f.drafts()).map((d) => [d.id, d.event]), [[replacement.id, "staff.requested"]]);
  assert.deepEqual(f.calls, ["visit-summary", "visit-summary", "visit-summary"]);
  assert.deepEqual((await f.store.listAuditEvents({ action: "agent.job_requested" })).map((e) => [e.outcome, e.actor.id]), Array(3).fill(["success", "desk-1"]));
});

test("end-to-end (#258 AC2, AC3): global Off and a read-only caller cannot request work", { timeout: 60000 }, async (t) => {
  const f = await clinic(t, { env: { VET_AGENTS_KILL_SWITCH: "true" } });
  const route = "/api/visits/v-1/agent-runs";
  const body = { agentId: "visit-summary" };
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  assert.equal(await f.store.getAgentState("visit-summary"), "on");
  assert.deepEqual(await f.desk.send("POST", route, body), { status: 409, body: { error: "agent disabled", code: "agent_disabled", agentId: "visit-summary", state: "off" } });
  assert.equal((await call(f.desk.base, route, { method: "POST", headers: { ...machine(TOKENS.read), ...JSON_HEADERS }, body })).status, 403);
  assert.deepEqual(await f.store.listAuditEvents({ action: "agent.job_requested" }), []);
  assert.deepEqual(await f.runs(), []);
  assert.deepEqual(f.calls, []);
});

test("end-to-end: closing a visit and booking a follow-up through staff approval drafts once per (event, agent), tagged, and Re-run supersedes (AC1, AC2, AC3, AC5)", { timeout: 60000 }, async (t) => {
  const f = await clinic(t);
  for (const id of ["visit-summary", "owner-reminder"]) assert.equal((await f.admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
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
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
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

test("end-to-end: a staff Re-run while a failed draft waits out its backoff runs it at once, with no clock movement (AC3)", { timeout: 60000 }, async (t) => {
  let healthy = false;
  const f = await clinic(t, { model: (agentId) => { if (!healthy) throw new Error("provider down"); return JSON.stringify(ANSWERS[agentId]); } });
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  await f.changeVisit({ status: "closed" });
  const waiting = await f.until(async () => (await f.runs()).find((run) => run.agentId === "visit-summary" && run.attempts === 1 && run.status === "queued"));
  healthy = true;
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await f.drafts(), [], "the backoff holds without a staff request");
  const response = await f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" });
  assert.deepEqual([response.status, response.body.id], [202, waiting.id], "the waiting job is the one re-run");
  const [draft] = await f.until(async () => { const d = await f.drafts(); return d.length && d; });
  assert.deepEqual([draft.agent, draft.event], ["visit-summary", "visit.closed"]);
  assert.deepEqual((await f.runs()).filter((run) => run.agentId === "visit-summary").map((run) => [run.id, run.status, run.attempts]), [[waiting.id, "drafted", 2]]);
});

// --- #256, #257, #258: recovery through the server's own background worker --------------------------------------------
test("end-to-end (#256 AC1, AC3): the normal worker recovers a stored proposal before the original worker resumes", { timeout: 60000 }, async (t) => {
  const f = await clinic(t, { startWorker: false });
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  await f.changeVisit({ status: "closed" });
  let resume;
  const stalled = new Promise((resolve) => { resume = resolve; });
  const workflow = { ...f.workflow, async proposal(input) {
    const published = await f.workflow.proposal(input);
    await stalled;
    return published;
  } };
  const approvals = createApprovalGate({ store: f.store, state: f.state, workflow, executor: f.service, diagnostics: () => {} });
  const replica = createAgentJobs({ evaluation: evidenceGate(f.store), store: f.store, state: f.jobState, approvals, workflow, roster: f.roster, clinicId: "north", env: {}, now: f.now, diagnostics: () => {}, runModel: f.runModel });
  const originalWorker = f.worker(replica);
  let stored;
  let recovered;
  try {
    [stored] = await f.until(async () => { const d = await f.drafts(); return d.length && d; });
    assert.deepEqual((await f.store.listAuditEvents({ requestId: stored.id })).map(({ action }) => action),
      ["workflow.proposal"], "the draft and its event commit while the original worker is stalled");
    f.clock.time += 60 * 60_000; // its lease runs out
    f.worker();
    recovered = await f.until(async () => (await f.runs()).find((run) => run.agentId === "visit-summary" && run.status === "drafted"));
  } finally {
    resume();
    await originalWorker.stop();
    await approvals.releaseLocal();
  }
  assert.deepEqual(f.calls, ["visit-summary"], "no second model call");
  assert.deepEqual((await f.runs()).find((run) => run.id === recovered.id), recovered, "the stale worker cannot change the recovered job");
  assert.deepEqual((await f.drafts()).map((d) => [d.id, d.agent, d.event]), [[stored.id, "visit-summary", "visit.closed"]]);
  assert.equal((await f.store.listAuditEvents({ requestId: stored.id })).filter((e) => e.action === "workflow.proposal").length, 1);
});

test("end-to-end (#257): while an attempt's audit cannot be written the job is held and unrelated jobs still run; once it can, it is audited once and finished", { timeout: 60000 }, async (t) => {
  let auditDown = true;
  const f = await clinic(t, { wrapJobStore: (store) => Object.assign(Object.create(store), { appendAuditEvent: async (input, options) => {
    if (auditDown && input.action === "agent.job" && input.metadata.fromAgent === "visit-summary") throw new Error("audit storage unavailable");
    return store.appendAuditEvent(input, options);
  } }) });
  for (const id of ["visit-summary", "owner-reminder"]) assert.equal((await f.admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
  await f.changeVisit({ status: "closed", followUp: FOLLOW_UP });
  await f.until(async () => (await f.runs()).some((run) => run.agentId === "owner-reminder" && run.status === "drafted"));
  await new Promise((r) => setTimeout(r, 200));
  const held = (await f.runs()).find((run) => run.agentId === "visit-summary");
  assert.equal(held.status, "running", "not marked drafted without its evidence");
  assert.deepEqual((await f.store.listAuditEvents({ action: "agent.job" })).map((e) => e.metadata.fromAgent), ["owner-reminder"]);
  auditDown = false;
  f.clock.time += 60_000; // past the audit retry delay
  await f.until(async () => (await f.runs()).some((run) => run.agentId === "visit-summary" && run.status === "drafted"));
  const audits = (await f.store.listAuditEvents({ action: "agent.job" })).filter((e) => e.metadata.fromAgent === "visit-summary");
  assert.deepEqual(audits.map((e) => [e.outcome, e.metadata.attempt]), [["success", 1]]);
  assert.deepEqual(f.calls.sort(), ["owner-reminder", "visit-summary"], "evidence is retried, the model is not");
  assert.deepEqual((await f.drafts()).map((d) => d.agent), ["owner-reminder", "visit-summary"]);
});

test("end-to-end (#257 AC1–AC3): the scheduled worker audits an abandoned lease before running again", { timeout: 60000 }, async (t) => {
  let fault = "mismatched clinic";
  let key;
  const rejected = [];
  const f = await clinic(t, { startWorker: false, wrapJobStore: (store) => Object.assign(Object.create(store), {
    async appendAuditEvent(input, options) {
      if (input.requestId !== key || input.action !== "agent.job" || !fault) return store.appendAuditEvent(input, options);
      if (fault === "mismatched clinic") {
        try {
          return await store.appendAuditEvent({ ...input, clinicId: "foreign" }, options);
        } catch (error) {
          rejected.push(error.code);
          throw error;
        }
      }
      rejected.push("append unavailable");
      throw new Error("audit storage unavailable");
    },
  }) });
  for (const id of ["visit-summary", "owner-reminder"]) assert.equal((await f.admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
  await f.changeVisit({ status: "closed", followUp: FOLLOW_UP });
  const { id } = (await f.runs()).find((run) => run.agentId === "visit-summary");
  key = attemptRequestId(id, 1);
  await f.jobState.transition(JOBS_TABLE, id, (job) => ({ data: { ...job, status: "running", attempts: 1, claim: "expired-worker", leaseUntil: f.clock.time - 1 } }));
  const persisted = async () => (await f.jobState.get(JOBS_TABLE, id)).data;
  const waiting = (at) => f.until(async () => {
    const job = await persisted();
    return (job.status !== "running" || (job.owedAudit?.attempt === 1 && job.claim === null && job.leaseUntil > at)) && job;
  });

  f.worker();
  const first = await waiting(f.clock.time);
  assert.deepEqual([first.status, first.attempts, first.owedAudit?.attempt], ["running", 1, 1], "an unconfirmed audit blocks the abandoned job");
  await f.until(async () => (await f.runs()).some((run) => run.agentId === "owner-reminder" && run.status === "drafted"));
  assert.deepEqual(rejected, ["AUDIT_CLINIC_MISMATCH"]);
  assert.deepEqual(f.calls, ["owner-reminder"], "the affected job is blocked while another job drafts");

  fault = "before append";
  f.clock.time = first.leaseUntil;
  const second = await waiting(f.clock.time);
  assert.deepEqual(rejected, ["AUDIT_CLINIC_MISMATCH", "append unavailable"]);
  const visible = (await f.runs()).find((run) => run.id === id);
  assert.deepEqual([visible.status, visible.attempts], ["running", 1]);
  assert.deepEqual(await f.store.listAuditEvents({ action: "agent.job", requestId: key }), []);

  fault = null;
  f.clock.time = second.leaseUntil;
  await f.until(async () => (await f.runs()).some((run) => run.id === id && run.status === "drafted"));
  const job = await persisted();
  const audits = (await f.store.listAuditEvents({ action: "agent.job" })).filter((e) => e.metadata.fromAgent === "visit-summary");
  assert.deepEqual(audits.map((e) => [e.metadata.attempt, e.outcome, e.metadata.reason ?? null]), [[1, "failure", "lease_expired"], [2, "success", null]]);
  const [started] = await f.store.listAuditEvents({ action: "workflow.run_start", requestId: job.runId });
  assert.ok(audits[0].sequence < started.sequence, "the abandoned attempt is on disk before the next run starts");
  const proposals = (await f.store.listAuditEvents({ action: "workflow.proposal" })).filter((event) => event.runId === job.runId);
  assert.deepEqual(proposals.map((event) => event.target.id), [job.proposalId]);
  assert.deepEqual((await f.drafts()).map((draft) => draft.agent), ["owner-reminder", "visit-summary"]);
  assert.deepEqual(f.calls, ["owner-reminder", "visit-summary"]);
});

test("end-to-end (#258): duplicate Re-run clicks during a backoff name one job and one draft, and a paused agent's Re-run is refused and neither the refusal nor the resume ends the backoff (#58)", { timeout: 60000 }, async (t) => {
  let healthy = false;
  const f = await clinic(t, { startWorker: false, model: (agentId) => { if (!healthy) throw new Error("provider down"); return JSON.stringify(ANSWERS[agentId]); } });
  const worker = f.worker();
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  await f.changeVisit({ status: "closed" });
  const waiting = await f.until(async () => (await f.runs()).find((run) => run.agentId === "visit-summary" && run.attempts === 1 && run.status === "queued"));
  healthy = true;
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "paused", reason: "testing" })).status, 200);
  assert.equal((await f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" })).status, 409);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual((await f.runs()).filter((run) => run.agentId === "visit-summary").map((run) => [run.status, run.attempts]), [["held", 1]], "the switch is not bypassed");
  assert.deepEqual(f.calls, ["visit-summary"]);
  const deadline = (await f.jobState.get(JOBS_TABLE, waiting.id)).data.nextAt;
  // Both requests must reach the same unfinished job before the worker can finish it.
  await worker.stop();
  assert.equal((await f.admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  assert.equal((await f.jobState.get(JOBS_TABLE, waiting.id)).data.nextAt, deadline, "resuming preserves the backoff");
  assert.ok(deadline > f.clock.time);
  const clicks = await Promise.all([1, 2].map(() => f.desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "visit-summary" })));
  assert.deepEqual(clicks.map((r) => [r.status, r.body.id]), [[202, waiting.id], [202, waiting.id]]);
  f.worker();
  await f.until(async () => (await f.drafts()).length);
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual((await f.drafts()).map((d) => d.agent), ["visit-summary"], "one draft");
  assert.deepEqual(f.calls, ["visit-summary", "visit-summary"]);
});
