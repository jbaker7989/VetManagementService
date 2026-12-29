// #57 MA-15 follow-up: recovery across the proposal-recording boundary, fail-closed attempt audits, a staff re-run
// that ends a backoff, and a stored draft surviving a switch change (#58). Unit tests, and integration tests over the
// real SQLite and PostgreSQL 16 authorities (VET_PG_TEST_URL), two "processes" over one authority. Synthetic data.
import test from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { isToken } from "../lib/auditEvents.js";
import { ADAPTERS, DESK } from "./helpers/durableAdapters.js";
import { ADMIN, clinicOver, crashAfterDraft, processOver } from "./helpers/ma15.js";

const APPROVALS = "pending_approvals";
const never = () => new Promise(() => {});
const until = async (check) => { for (let i = 0; i < 500; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out waiting"); };
const proposalEvents = async (store, id) => (await store.listAuditEvents({ requestId: id })).filter((e) => e.action === "workflow.proposal");
const allProposals = (store) => store.listAuditEvents({ action: "workflow.proposal" });

// --- unit ---------------------------------------------------------------------------------------------------------
test("unit: an attempt's audit request id is a valid token, the same for one (job, attempt) and different otherwise", () => {
  const id = jobs.attemptRequestId("3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c:visit.closed:visit-summary", 2);
  assert.ok(isToken(id));
  assert.equal(id, jobs.attemptRequestId("3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c:visit.closed:visit-summary", 2));
  assert.notEqual(id, jobs.attemptRequestId("3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c:visit.closed:visit-summary", 3));
  assert.notEqual(id, jobs.attemptRequestId("3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c:visit.closed:bill-draft", 2));
  assert.throws(() => jobs.attemptRequestId("job", 0), TypeError);
});

test("unit: a job released for an unwritten audit keeps the audit owed, gives the claim back and waits briefly", () => {
  const job = { agentId: "visit-summary", status: "running", attempts: 2, claim: "c", leaseUntil: 999, abandonedAttempt: 1 };
  const owed = { attempt: 1, outcome: "failure", reason: "lease_expired" };
  assert.deepEqual(jobs.releasedPatch(job, 100, owed), { status: "running", attempts: 1, claim: null, leaseUntil: 100 + jobs.AUDIT_RETRY_MS, owedAudit: owed });
  assert.deepEqual(jobs.claimJob(jobs.releasedPatch(job, 100, owed), 100 + jobs.AUDIT_RETRY_MS, 10).attempts, 2, "the next claim is the same attempt again");
});

for (const [name, factory, skip] of ADAPTERS) {
  // --- 1: the proposal-recording boundary ---------------------------------------------------------------------------
  test(`integration (${name}): a worker that died after storing its draft but before its proposal event is recorded is recovered with one proposal event, no model call, and an approvable draft`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    // Process A stores the draft row, then never records its proposal event (it died there).
    const A = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (w) => ({ ...w, proposal: never }) });
    const B = processOver(f.second, { runModel: f.runModel });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    A.jobs.runOnce().catch(() => {});
    const [{ id, data }] = await until(async () => { const rows = await f.a.state.list(APPROVALS, { anyAge: true }); return rows.length && rows; });
    const job = await f.row("visit-summary");
    assert.deepEqual([data.agent, data.trigger, data.run.runId], ["visit-summary", { event: "visit.closed", jobId: job.id }, job.data.runId]);
    assert.deepEqual(await allProposals(f.first), [], "crash precedes the event append");
    await f.due(job.id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"], "the stored draft is the job's result");
    assert.equal((await proposalEvents(f.first, id)).length, 1, "its proposal event is recorded once");
    assert.deepEqual([(await f.row("visit-summary")).data.status, (await f.row("visit-summary")).data.proposalId], ["drafted", id]);
    assert.deepEqual((await f.drafts(B.gate)).map((d) => d.id), [id], "one draft, the stored one");
    const owner = await B.gate.sessionForStaff(id, "none", async (session) => session.startsWith("agent:"));
    assert.equal(await B.gate.approve(owner, id, { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" }), true, "it can be decided");
    assert.deepEqual((await allProposals(f.first)).map((e) => [e.target.id, e.runId]), [[id, job.data.runId]], "exactly one proposal across all statuses");
    assert.equal(await B.jobs.runOnce(), false, "another recovery pass has nothing to do");
    assert.equal((await f.first.listVisits()).find((v) => v.id === f.visitId).visitSummary.reason, "Rex was limping.");
  });

  test(`integration (${name}, #256 AC1–AC3): a rejected proposal append preserves the stored row for recovery`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    let storedId;
    const A = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (w) => ({ ...w, proposal: async ({ proposalId }) => {
      storedId = proposalId;
      throw new Error("proposal append unavailable");
    } }) });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    await A.jobs.runOnce().catch(() => {});
    const job = await f.row("visit-summary");
    assert.deepEqual((await f.a.state.list(APPROVALS, { anyAge: true })).map((row) => row.id), [storedId], "keep the row when the append rejects");
    assert.deepEqual(await allProposals(f.first), []);
    await f.due(job.id, { leaseUntil: 0 });
    const B = processOver(f.second, { runModel: f.runModel });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"]);
    assert.deepEqual((await allProposals(f.first)).map((e) => e.target.id), [storedId]);
    assert.equal((await f.row("visit-summary")).data.proposalId, storedId);
  });

  test(`integration (${name}, #256 AC1–AC3): losing acknowledgement of the proposal insert still adopts the committed row`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const A = processOver(f.first, { runModel: f.runModel, wrapGateState: (state) => ({ ...state,
      async addCapped(table, row, options) {
        const added = await state.addCapped(table, row, options);
        if (table === APPROVALS && added) throw new Error("connection lost after proposal commit");
        return added;
      },
    }) });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    await A.jobs.runOnce().catch(() => {});
    const [{ id }] = await f.a.state.list(APPROVALS, { anyAge: true });
    assert.deepEqual(await allProposals(f.first), [], "no event was appended after the lost acknowledgement");
    const job = await f.row("visit-summary");
    await f.due(job.id, { leaseUntil: 0, nextAt: 0 });
    const B = processOver(f.second, { runModel: f.runModel });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"], "recovery uses the committed proposal instead of redrafting");
    assert.deepEqual((await allProposals(f.first)).map((e) => e.target.id), [id]);
    assert.equal((await f.row("visit-summary")).data.proposalId, id);
  });

  test(`integration (${name}, #256 AC1, AC3): after the success audit commits, a failed job update recovers even if staff already approved`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const A = processOver(f.first, { runModel: f.runModel, wrapState: (state) => ({ ...state, transition: (table, id, fn) =>
      state.transition(table, id, async (current, at, getMeta) => {
        const next = await fn(current, at, getMeta);
        if (table === JOBS_TABLE && next?.data.status === "drafted") throw new Error("job update unavailable");
        return next;
      }) }) });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    await A.jobs.runOnce().catch(() => {});
    const [draft] = await f.drafts();
    assert.ok(draft, "proposal and success audit were durable before the job write failed");
    await A.gate.whenRecorded(draft.id);
    assert.deepEqual((await f.jobAudits()).map(([outcome]) => outcome), ["success"]);
    const B = processOver(f.second, { runModel: f.runModel });
    const owner = await B.gate.sessionForStaff(draft.id, "none", async (session) => session.startsWith("agent:"));
    assert.equal(await B.gate.approve(owner, draft.id, { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" }), true);
    assert.deepEqual(await f.drafts(B.gate), []);
    const job = await f.row("visit-summary");
    assert.equal(job.data.status, "running", "the injected write fault left the original job recoverable");
    await f.due(job.id, { leaseUntil: 0, nextAt: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"], "a decided proposal is still the original run's result");
    assert.deepEqual((await allProposals(f.first)).map((e) => e.target.id), [draft.id]);
    const { status, proposalId } = (await f.row("visit-summary")).data;
    assert.deepEqual([status, proposalId], ["drafted", draft.id]);
  });

  test(`integration (${name}): a worker that died after recording the proposal event but before marking its row recorded is recovered without a second proposal event`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    let recorded;
    const wait = new Promise((resolve) => { recorded = resolve; });
    // Process A records the event, then dies before the stored row is updated with it (and before the job is finished).
    const A = processOver(f.first, { runModel: f.runModel,
      wrapWorkflow: (w) => ({ ...w, proposal: async (input) => { await w.proposal(input); recorded(); return never(); } }) });
    const B = processOver(f.second, { runModel: f.runModel });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    A.jobs.runOnce().catch(() => {});
    await wait;
    const [{ id }] = await f.a.state.list(APPROVALS, { anyAge: true });
    await f.due((await f.row("visit-summary")).id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"]);
    assert.equal((await proposalEvents(f.first, id)).length, 1);
    assert.equal((await f.row("visit-summary")).data.proposalId, id);
    assert.deepEqual((await f.drafts(B.gate)).map((d) => d.id), [id]);
  });

  // --- 2: every attempt has durable evidence before the job moves on -------------------------------------------------
  test(`integration (${name}): when an abandoned attempt cannot be audited the job does not run, and it runs once the audit is durable`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    let entered;
    const inside = new Promise((resolve) => { entered = resolve; });
    const A = processOver(f.first, { runModel: async () => { entered(); return never(); } });
    let auditDown = true;
    const B = processOver(f.second, { runModel: f.runModel, wrapStore: (store) => Object.assign(Object.create(store), {
      appendAuditEvent: async (input, options) => { if (auditDown && input.action === "agent.job") throw new Error("audit storage unavailable"); return store.appendAuditEvent(input, options); } }) });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    A.jobs.runOnce().catch(() => {});
    await inside;
    const jobId = (await f.row("visit-summary")).id;
    await f.due(jobId, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, [], "fail closed: no model call without the dead attempt's evidence");
    let job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.attempts, job.claim, job.owedAudit], ["running", 1, null, { attempt: 1, outcome: "failure", reason: "lease_expired" }]);
    assert.equal(await B.jobs.runOnce(), false, "waits before retrying the audit");
    assert.deepEqual(await f.jobAudits(), []);

    auditDown = false;
    await f.due(jobId, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "lease_expired", "visit.closed"], ["success", "visit-summary", 2, null, "visit.closed"]]);
    job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.attempts, job.owedAudit ?? null], ["drafted", 2, null]);
  });

  test(`integration (${name}): a failed attempt whose audit cannot be written is held, then audited once and backed off; a lost acknowledgement is not a second event`, { skip, timeout: 60000 }, async (t) => {
    let auditDown = true;
    let loseAck = false;
    const f = await clinicOver(t, factory, { enable: ["visit-summary"], model: () => { throw new Error("provider"); } });
    const B = processOver(f.first, { runModel: f.runModel, wrapStore: (store) => Object.assign(Object.create(store), {
      appendAuditEvent: async (input, options) => {
        if (input.action !== "agent.job") return store.appendAuditEvent(input, options);
        if (auditDown) throw new Error("audit storage unavailable");
        const event = await store.appendAuditEvent(input, options);
        if (loseAck) { loseAck = false; throw new Error("connection lost after commit"); }
        return event;
      } }) });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    assert.equal(await B.jobs.runOnce(), true);
    let { id, data } = await f.row("visit-summary");
    assert.deepEqual([data.status, data.attempts, data.owedAudit], ["running", 1, { attempt: 1, outcome: "failure", reason: "agent_error", next: "retry" }], "not queued for a retry without evidence");

    auditDown = false;
    loseAck = true;
    await f.due(id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    ({ data } = await f.row("visit-summary"));
    assert.equal(data.status, "running", "the acknowledgement was lost, so the job is still held");
    await f.due(id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    ({ data } = await f.row("visit-summary"));
    assert.deepEqual([data.status, data.attempts, data.owedAudit ?? null], ["queued", 1, null]);
    assert.equal(data.nextAt - Date.parse(data.finishedAt), 60_000, "the first backoff, from when the evidence was durable");
    assert.deepEqual(f.calls, ["visit-summary"], "flushing evidence never calls the model");
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "agent_error", "visit.closed"]], "exactly one event for the attempt");
  });

  // --- 3: an explicit staff re-run ends a backoff or deferral ---------------------------------------------------------
  test(`integration (${name}): a staff re-run makes a job that is waiting out its backoff, or deferred, due at once (AC3)`, { skip, timeout: 60000 }, async (t) => {
    let healthy = false;
    const f = await clinicOver(t, factory, { enable: ["visit-summary"], model: (agentId) => { if (!healthy) throw new Error("provider"); return JSON.stringify({ reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." }); } });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    assert.equal(await f.a.jobs.runOnce(), true);
    const { id } = await f.row("visit-summary");
    assert.equal(await f.a.jobs.runOnce(), false, "waiting out the 1-minute backoff");
    healthy = true;
    assert.deepEqual(await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK }), { id });
    assert.equal(await f.a.jobs.runOnce(), true, "the staff request is due now");
    assert.deepEqual((await f.drafts()).map((d) => d.agent), ["visit-summary"]);
    assert.equal((await f.first.listAuditEvents({ action: "agent.job_requested" })).length, 1, "the request is audited");

    await f.first.upsertVisit({ id: f.visitId, diagnosis: "Cruciate rupture" }, { source: "ui", actor: DESK });
    const rerun = await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK });
    await f.due(rerun.id, { status: "deferred", deferredAt: 1, nextAt: Number.MAX_SAFE_INTEGER });
    assert.equal(await f.a.jobs.runOnce(), false, "deferred until a provider is back");
    assert.deepEqual(await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK }), rerun);
    assert.equal(await f.a.jobs.runOnce(), true);
  });

  // --- #58: a switch change keeps a draft that was already stored ----------------------------------------------------
  test(`integration (${name}): a stored draft is adopted and kept pending when its agent is switched off before recovery (#58)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const { B, stored } = await crashAfterDraft(f);
    await f.first.setAgentState("visit-summary", "off", { actor: ADMIN, reason: "testing" });
    await f.due((await f.row("visit-summary")).id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    const job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.proposalId], ["drafted", stored.id], "work started before the switch completes as drafted");
    assert.deepEqual((await f.drafts(B.gate)).map((d) => d.id), [stored.id]);
    assert.deepEqual(f.calls, ["visit-summary"]);
    assert.equal((await f.first.listAuditEvents({ requestId: stored.id })).filter((e) => e.action === "workflow.proposal_terminal").length, 0, "never cancelled");
    assert.ok((await f.first.listAuditEvents({ action: "agent.job" })).every((e) => e.metadata.reason !== "cancelled"));
  });
}

test("unit: a staff re-run makes a waiting or deferred job due now and keeps its attempts; running and finished jobs are left alone (#258)", () => {
  const queued = { status: "queued", attempts: 1, nextAt: 61_000, queuedAt: 0 };
  assert.deepEqual(jobs.rerunPatch(queued, 1000), { ...queued, nextAt: 1000 });
  assert.deepEqual(jobs.rerunPatch({ ...queued, nextAt: 500 }, 1000), { ...queued, nextAt: 500 }, "never later than it was");
  assert.deepEqual(jobs.rerunPatch({ status: "deferred", attempts: 0, nextAt: 9e15, deferredAt: 1, sourceDigest: "d" }, 1000), { status: "deferred", attempts: 0, nextAt: 1000, deferredAt: 1 }, "runs on the record as it is now");
  for (const status of ["running", "drafted", "failed", "skipped"]) assert.equal(jobs.rerunPatch({ ...queued, status }, 1000), null, status);
});
