// #57 MA-15 follow-up: recovery across the proposal-recording boundary, fail-closed attempt audits, a staff re-run
// that ends a backoff, and a stored draft surviving a switch change (#58). Unit tests, and integration tests over the
// real SQLite and PostgreSQL 16 authorities (VET_PG_TEST_URL), two "processes" over one authority. Synthetic data.
import test from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../lib/agents/jobs.js";
import { JOBS_TABLE, draftSessionOf } from "../lib/agents/jobRecords.js";
import { PROVIDER_UNAVAILABLE } from "../lib/agents/providerOutage.js";
import { isToken } from "../lib/auditEvents.js";
import { ADAPTERS, DESK } from "./helpers/durableAdapters.js";
import { ADMIN, clinicOver, crashAfterDraft, FOLLOW_UP, processOver } from "./helpers/ma15.js";
import { overlappingReruns } from "./helpers/rerunBarrier.js";

const APPROVALS = "pending_approvals";
const never = () => new Promise(() => {});
const until = async (check) => { for (let i = 0; i < 500; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out waiting"); };
const proposalEvents = async (store, id) => (await store.listAuditEvents({ requestId: id })).filter((e) => e.action === "workflow.proposal");
const allProposals = (store) => store.listAuditEvents({ action: "workflow.proposal" });

async function seedLegacyDraft(f, { draft, proposalId }) {
  const original = await f.row("visit-summary");
  await f.a.state.put(APPROVALS, {
    id: proposalId, owner: draftSessionOf(original.data), ttlMs: draft.ttlMs, data: draft.item,
  });
}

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
    // Reproduce a legacy worker that stored its draft row and stopped before recording its proposal event.
    const A = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (w) => ({ ...w, async proposal(input) {
      await seedLegacyDraft(f, input);
      return never();
    } }) });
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
    const A = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (w) => ({ ...w, proposal: async (input) => {
      storedId = input.proposalId;
      await seedLegacyDraft(f, input);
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

  test(`integration (${name}, #256 AC1–AC3): losing acknowledgement of the atomic publication still adopts the committed row`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const A = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (w) => ({ ...w,
      async proposal(input) {
        await w.proposal(input);
        throw new Error("connection lost after proposal commit");
      },
    }) });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    await A.jobs.runOnce().catch(() => {});
    const [{ id }] = await f.a.state.list(APPROVALS, { anyAge: true });
    assert.deepEqual((await allProposals(f.first)).map((e) => e.target.id), [id], "the event was committed with the row");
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
    // A legacy worker recorded the event but died before marking the row or finishing the job.
    const A = processOver(f.first, { runModel: f.runModel,
      wrapWorkflow: (w) => ({ ...w, async proposal(input) {
        await seedLegacyDraft(f, input);
        await w.proposal({ ...input, draft: undefined });
        recorded();
        return never();
      } }) });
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

  test(`integration (${name}, #257 AC1–AC3): two recoverers keep the original audit through an outage and lost acknowledgement`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory);
    // The first admitted run stores a proposal but dies without its attempt audit.
    const { stored } = await crashAfterDraft(f);
    const { id } = await f.row("visit-summary");
    const key = jobs.attemptRequestId(id, 1);
    const query = { requestId: key, action: "agent.job" };
    const reopen = () => f.due(id, { leaseUntil: 0 });
    const debt = async () => (await f.row("visit-summary")).data;
    let resume, started;
    const blocked = new Promise((resolve) => { resume = resolve; });
    const entered = new Promise((resolve) => { started = resolve; });
    const stale = processOver(f.first, { runModel: f.runModel, wrapStore: (store) => Object.assign(Object.create(store), {
      async appendAuditEvent(input, options) {
        if (input.requestId !== key) return store.appendAuditEvent(input, options);
        started();
        await blocked;
        return store.appendAuditEvent(input, options);
      },
    }) });
    let fault = "before";
    const attempted = [];
    const current = processOver(f.second, { runModel: f.runModel, wrapStore: (store) => Object.assign(Object.create(store), {
      async appendAuditEvent(input, options) {
        if (input.action !== "agent.job" || input.metadata.fromAgent !== "visit-summary") return store.appendAuditEvent(input, options);
        attempted.push(input.requestId);
        if (fault === "before") throw new Error("audit append rejected before commit");
        const event = await store.appendAuditEvent(input, options);
        if (fault === "after") throw new Error("audit acknowledgement lost after commit");
        return event;
      },
    }) });

    await reopen();
    const recovering = stale.jobs.runOnce();
    try {
      await entered;
      assert.equal(await current.jobs.runOnce(), false, "the first recovery lease is still live");
      await reopen(); // the recovery worker also loses its lease, before the append lands
      for (let i = 0; i < 3; i++) {
        assert.equal(await current.jobs.runOnce(), true);
        const held = await debt();
        assert.deepEqual([held.status, held.attempts, held.claim, held.owedAudit.attempt], ["running", 1, null, 1]);
        assert.ok(held.leaseUntil > await current.state.clock());
        assert.equal(await current.jobs.runOnce(), false, "the failed append is rate-limited");
        assert.deepEqual(await f.first.listAuditEvents(query), []);
        await reopen();
      }
      assert.deepEqual(attempted, [key, key, key], "each take-over still owes the same event");

      await current.jobs.runOnce(); // put the affected job back into its audit retry window
      await f.first.upsertVisit({ id: f.visitId, followUp: FOLLOW_UP }, { source: "ui", actor: DESK });
      assert.equal(await current.jobs.runOnce(), true, "the unrelated follow-up job progresses during the outage");
      assert.equal((await f.row("owner-reminder")).data.status, "drafted");
      assert.deepEqual(f.calls, ["visit-summary", "owner-reminder"]);

      fault = "after";
      await reopen();
      assert.equal(await current.jobs.runOnce(), true);
      const [committed] = await f.first.listAuditEvents(query);
      assert.ok(committed, "the attempt audit committed but did not acknowledge the worker");
      assert.deepEqual([(await debt()).status, (await debt()).attempts], ["running", 1]);

      fault = null;
      await reopen();
      assert.equal(await current.jobs.runOnce(), true);
      const finished = await debt();
      assert.deepEqual([finished.status, finished.proposalId, finished.owedAudit], ["drafted", stored.id, null]);
      resume();
      await recovering;
      assert.deepEqual(await debt(), finished, "a stale worker cannot advance the job even if its late append succeeds");
      assert.equal(await current.jobs.runOnce(), false);
      assert.deepEqual(await f.first.listAuditEvents(query), [committed]);
      const audits = (await f.first.listAuditEvents({ action: "agent.job" })).filter((e) => e.metadata.fromAgent === "visit-summary");
      assert.deepEqual(audits.map((e) => [e.metadata.attempt, e.outcome]), [[1, "failure"], [2, "success"]]);
      assert.deepEqual((await allProposals(f.first)).filter((e) => e.runId === finished.runId).map((e) => e.target.id), [stored.id]);
      assert.deepEqual(f.calls, ["visit-summary", "owner-reminder"], "recovery adopts the durable proposal without redrafting");
    } finally {
      resume();
      await recovering;
    }
  });

  test(`integration (${name}, #257 AC1–AC3): a crash after the audit and before admission does not spend an attempt`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    const { id } = await f.row("visit-summary");
    await f.due(id, { status: "running", attempts: 1, claim: "old", leaseUntil: 0 });
    const failed = processOver(f.first, { runModel: f.runModel, wrapStore: (store) => Object.assign(Object.create(store), {
      async getAgentState() { throw new Error("worker lost before run admission"); },
    }) });
    await assert.rejects(failed.jobs.runOnce(), /worker lost before run admission/);
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "lease_expired", "visit.closed"]]);
    await f.due(id, { leaseUntil: 0 });
    const current = processOver(f.second, { runModel: f.runModel });
    assert.equal(await current.jobs.runOnce(), true);
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "lease_expired", "visit.closed"], ["success", "visit-summary", 2, null, "visit.closed"]]);
    assert.deepEqual(f.calls, ["visit-summary"]);
    assert.equal((await f.row("visit-summary")).data.attempts, 2);
  });

  test(`integration (${name}, #257 AC1–AC3): the third abandoned attempt stays open past freshness and fails only after its audit`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    const { id } = await f.row("visit-summary");
    const key = jobs.attemptRequestId(id, 3);
    await f.due(id, { status: "running", attempts: 3, claim: "old", leaseUntil: 0, queuedAt: await f.a.state.clock() - jobs.STALE_MS - 60_000 });
    let auditDown = true;
    const current = processOver(f.second, { runModel: f.runModel, wrapStore: (store) => Object.assign(Object.create(store), {
      async appendAuditEvent(input, options) {
        if (auditDown && input.requestId === key) throw new Error("audit storage unavailable");
        return store.appendAuditEvent(input, options);
      },
    }) });
    assert.equal(await current.jobs.runOnce(), true);
    assert.equal((await f.row("visit-summary")).data.status, "running");
    assert.deepEqual(await f.jobAudits(), []);
    assert.deepEqual(await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK }), { id }, "Re-run cannot bypass the overdue audit");
    await f.first.setAgentState("visit-summary", "off", { actor: ADMIN, reason: "testing" });
    assert.equal((await f.row("visit-summary")).data.status, "running", "off does not discard the debt");
    auditDown = false;
    await f.due(id, { leaseUntil: 0 });
    assert.equal(await current.jobs.runOnce(), true);
    const job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.attempts, job.owedAudit], ["failed", 3, null]);
    assert.equal(await current.jobs.runOnce(), false);
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 3, "lease_expired", "visit.closed"]]);
    assert.deepEqual(await allProposals(f.first), []);
    assert.deepEqual(f.calls, []);
  });

  test(`integration (${name}, #257 AC1–AC3): an unrelated audit conflict cannot settle an abandoned attempt`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory);
    await f.first.upsertVisit({ id: f.visitId, status: "closed", followUp: FOLLOW_UP }, { source: "ui", actor: DESK });
    const { id } = await f.row("visit-summary");
    const key = jobs.attemptRequestId(id, 1);
    await f.due(id, { status: "running", attempts: 1, claim: "old", leaseUntil: 0 });
    await f.first.appendAuditEvent({ action: "agent.job", outcome: "failure", requestId: key, actor: f.a.workflow.executor,
      target: { type: "visit", id: "different-visit" }, metadata: { source: "workflow", fromAgent: "visit-summary", attempt: 1, reason: "lease_expired", agentEvent: "visit.closed" } });
    const current = processOver(f.second, { runModel: f.runModel });
    assert.equal(await current.jobs.runOnce(), true);
    assert.equal(await current.jobs.runOnce(), true, "an independent job still progresses");
    const job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.attempts, job.owedAudit?.attempt], ["running", 1, 1]);
    assert.deepEqual(f.calls, ["owner-reminder"]);
    assert.equal(await current.jobs.runOnce(), false);
  });

  // --- 3: an explicit staff re-run ends a backoff or deferral ---------------------------------------------------------
  test(`integration (${name}, #258 AC1–AC3): concurrent Re-runs advance a deferred job and supersede its prior draft`, { skip, timeout: 60000 }, async (t) => {
    let available = true;
    const f = await clinicOver(t, factory, { enable: ["visit-summary"], model: () => {
      if (!available) throw Object.assign(new Error("fixture provider unavailable"), { code: PROVIDER_UNAVAILABLE });
      return JSON.stringify({ reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." });
    } });
    const other = processOver(f.second, { runModel: f.runModel });
    const request = { agentId: "visit-summary", visitId: f.visitId, actor: DESK };
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    assert.equal(await f.drain(), 1);
    const [prior] = await f.drafts();
    available = false;
    const waiting = await f.a.jobs.request(request);
    assert.equal(await f.a.jobs.runOnce(), true);
    const deadline = (await f.a.state.clock()) + 600_000;
    await f.due(waiting.id, { nextAt: deadline });
    const deferred = await f.a.state.get(JOBS_TABLE, waiting.id);
    assert.equal(deferred.data.status, "deferred");
    assert.ok(deferred.data.sourceDigest);
    await f.first.upsertVisit({ id: f.visitId, diagnosis: "Changed source record" }, { source: "ui", actor: DESK });
    const switchTo = (state) => f.second.setAgentState("visit-summary", state, { actor: ADMIN, reason: "testing" });
    await switchTo("paused");
    await assert.rejects(other.jobs.request(request), { code: "agent_disabled", status: 409, state: "paused" });
    await switchTo("on");
    assert.deepEqual(await f.a.state.get(JOBS_TABLE, waiting.id), deferred, "pause and resume preserve the deferral");
    available = true;
    assert.equal(await other.jobs.runOnce(), false);
    assert.deepEqual(await Promise.all([f.a.jobs.request(request), other.jobs.request(request)]), [waiting, waiting]);
    const due = await other.state.get(JOBS_TABLE, waiting.id);
    const at = await other.state.clock();
    const processed = await f.drain(other.jobs);
    const drafts = await f.drafts(other.gate);
    assert.deepEqual([due.data.nextAt <= at, at < deadline, processed, drafts.some((draft) => draft.id !== prior.id)],
      [true, true, 1, true], "the worker replaces the draft before the original deadline");
    assert.deepEqual([due.data.attempts, due.data.sourceDigest], [deferred.data.attempts, undefined]);
    const [replacement] = drafts;
    assert.notEqual(replacement.id, prior.id);
    assert.deepEqual(drafts.map((draft) => [draft.id, draft.event]), [[replacement.id, "staff.requested"]]);
    assert.deepEqual((await f.first.listAuditEvents({ action: "agent.job_requested" })).map((event) => event.outcome), ["success", "success", "success"]);
    const later = await f.a.jobs.request(request);
    assert.notEqual(later.id, waiting.id, "a new request after completion starts a new job");
  });

  test(`integration (${name}, #258 AC2, AC3): overlapping Re-runs reuse the job completed between writers`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { model: (_agent, attempt) => {
      if (attempt === 1) throw new Error("synthetic provider error");
      return JSON.stringify({ reason: "Limping", findings: "Sore leg", treatment: "Full exam", whenToCall: "If worse" });
    } });
    const worker = processOver(f.second, { runModel: f.runModel });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    assert.equal(await worker.jobs.runOnce(), true);
    const waiting = await f.row("visit-summary");
    assert.ok(waiting.data.nextAt > await worker.state.clock(), "the first attempt left a real future backoff");

    const barrier = overlappingReruns();
    const first = processOver(f.first, { wrapStore: barrier.wrap });
    const second = processOver(f.second, { wrapStore: barrier.wrap });
    const request = { agentId: "visit-summary", visitId: f.visitId, actor: DESK, staffSessionId: "synthetic-sign-in" };
    const requests = [first.jobs.request(request), second.jobs.request(request)];
    let accepted;
    try {
      assert.equal(await Promise.race([barrier.bothAtWriter, ...requests]), undefined);
      accepted = await Promise.race(requests);
      assert.deepEqual(accepted, { id: waiting.id });
      assert.equal(await worker.jobs.runOnce(), true);
      assert.equal((await worker.state.get(JOBS_TABLE, waiting.id)).data.status, "drafted");
    } finally {
      barrier.release();
    }
    const ids = (await Promise.all(requests)).map(({ id }) => id);
    t.diagnostic("Job IDs committed by the two requests: " + JSON.stringify(ids));
    assert.deepEqual(ids, [waiting.id, waiting.id]);
    assert.deepEqual((await f.rows()).filter(({ data }) => data.agentId === "visit-summary").map(({ id }) => id), [waiting.id]);
    assert.equal(await worker.jobs.runOnce(), false, "no duplicate work is runnable");
    assert.equal((await f.drafts(worker.gate)).length, 1);
    assert.equal((await f.first.listAuditEvents({ action: "workflow.proposal" })).length, 1);
    assert.equal((await f.first.listAuditEvents({ action: "agent.job_requested" })).length, 2);
  });

  test(`integration (${name}, #258 AC2, AC3): concurrent first clicks share one job and a running job keeps its audit debt`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const bothEntered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let entered = 0;
    const wrapStore = (store) => ({ ...store, async appendAuditEvent(input, options) {
      if (input.action === "agent.job_requested") {
        if (++entered === 2) bothEntered.resolve();
        await release.promise;
      }
      return store.appendAuditEvent(input, options);
    } });
    const a = processOver(f.first, { wrapStore });
    const b = processOver(f.second, { wrapStore });
    const request = { agentId: "visit-summary", visitId: f.visitId, actor: DESK };
    const replies = Promise.all([a.jobs.request(request), b.jobs.request(request)]);
    await Promise.race([bothEntered.promise, replies]);
    release.resolve();
    const [first, second] = await replies;
    const audits = () => f.first.listAuditEvents({ action: "agent.job_requested" });
    assert.deepEqual([second, (await f.rows()).map((row) => row.id), (await audits()).length], [first, [first.id], 2]);

    await f.due(first.id, { status: "running", attempts: 2, claim: "recovery", leaseUntil: await a.state.clock() + 60_000,
      queuedAt: await a.state.clock() - 2 * jobs.STALE_MS, owedAudit: { attempt: 1, outcome: "failure", reason: "lease_expired" } });
    const running = await a.state.get(JOBS_TABLE, first.id);
    assert.deepEqual(await b.jobs.request(request), first);
    assert.deepEqual(await f.rows(), [running]);
    assert.equal((await audits()).length, 3);
  });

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
