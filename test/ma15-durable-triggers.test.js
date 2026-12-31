// #57 MA-15: durable event triggers and on-demand re-run. Unit tests, and integration tests over the real SQLite and
// PostgreSQL 16 authorities (VET_PG_TEST_URL): two "processes" (two stores over one clinic authority), a real
// transaction rolled back after its job rows were written, a worker that dies after storing its draft, bounded retries
// and a switched-off agent. Lease lapse and backoff are moved on in the job row itself, so the database clock is never
// faked. Synthetic data and scripted models only.
import test from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../lib/agents/jobs.js";
import * as events from "../lib/agents/events.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createMemoryState } from "../lib/durableState.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import * as records from "../lib/agents/jobRecords.js";
import * as ui from "../public/agents.js";
import { ADAPTERS, DESK } from "./helpers/durableAdapters.js";
import { ANSWERS, clinicOver, crashAfterDraft, failingAtRequestRow, FOLLOW_UP, processOver } from "./helpers/ma15.js";

// --- unit ---------------------------------------------------------------------------------------------------------
test("unit (#258 AC2, AC3): a Re-run receipt covers the fixed ingress window of one staff sign-in and target", () => {
  const scope = { clinicId: "north", actorId: "desk-1", staffSessionId: "sign-in-1", visitId: "v-1", agentId: "visit-summary" };
  const key = records.rerunReceiptScope(scope);
  assert.equal(key, records.rerunReceiptScope({ ...scope }));
  for (const field of Object.keys(scope)) {
    assert.notEqual(key, records.rerunReceiptScope({ ...scope, [field]: "different" }), field);
  }
  assert.equal(records.rerunReceiptScope({ ...scope, staffSessionId: undefined }), null);
  assert.equal(key.includes(scope.staffSessionId), false);

  const acceptedAt = 5000;
  assert.equal(records.matchesRerunReceipt(4999, acceptedAt), true, "the other handler was already waiting");
  assert.equal(records.matchesRerunReceipt(6999, acceptedAt), true);
  assert.equal(records.matchesRerunReceipt(7000, acceptedAt), false, "the deadline is exclusive and fixed");
});

test("unit (#258 AC1–AC3): Re-run advances waiting work with its evidence intact and still needs an available provider", () => {
  const at = 10_000;
  const waiting = { attempts: 2, queuedAt: at - 100, nextAt: at + 60_000, runId: "prior-run", owedAudit: null };
  for (const status of ["queued", "deferred"]) {
    const job = { ...waiting, status, sourceDigest: "prior-source" };
    const due = jobs.rerunPatch(job, at);
    assert.deepEqual(due, { ...waiting, status, nextAt: at });
    assert.equal(jobs.claimJob(due, at, 5000).attempts, 3);
    assert.equal(jobs.rerunPatch(due, at + 1).nextAt, at, "a second click cannot postpone the job");
    assert.equal(job.nextAt, waiting.nextAt);
    if (status === "deferred") assert.equal(jobs.claimJob(due, at, 5000, { available: false }), null);
  }
  for (const status of ["held", "running"]) {
    assert.equal(jobs.rerunPatch({ ...waiting, status, owedAudit: { attempt: 2 } }, at), null);
  }
});

test("unit (#256 AC1, AC3): recovery matches the durable job, agent, event and run", async () => {
  const state = createMemoryState();
  const gate = createApprovalGate({ store: {}, state, workflow: {} });
  const session = "agent:visit-summary:visit";
  const identity = { jobId: "job", agent: "visit-summary", event: "visit.closed", runId: "run-1" };
  const seed = (id, { jobId, agent, event, runId }) => state.put("pending_approvals", {
    id, owner: session, ttlMs: 60_000, data: { agent, trigger: { jobId, event }, run: { runId }, proposalEventId: "recorded" },
  });
  await seed("wrong-job", { ...identity, jobId: "other-job" });
  await seed("wrong-agent", { ...identity, agent: "bill-draft" });
  await seed("wrong-event", { ...identity, event: "staff.requested" });
  await seed("wrong-run", { ...identity, runId: "old-run" });
  assert.equal(await gate.recoverDraft(session, identity), null, "another attempt cannot adopt an unrelated draft");
  await seed("original", identity);
  assert.equal(await gate.recoverDraft(session, identity), "original");
  assert.equal(await gate.recoverDraft(session, { ...identity, runId: "new-run" }), null);
});

test("unit: jobKey is a pure (event, trigger, agent) key and refuses anything else (AC1)", () => {
  const key = events.jobKey("3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c", "visit.closed", "bill-draft");
  assert.equal(key, events.jobKey("3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c", "visit.closed", "bill-draft"), "deterministic");
  for (const other of [["3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6d", "visit.closed", "bill-draft"], ["3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c", "followup.scheduled", "bill-draft"],
    ["3f1c2a9e-0b7d-4c1e-9a55-1d2e3f4a5b6c", "visit.closed", "visit-summary"]]) assert.notEqual(events.jobKey(...other), key);
  for (const bad of [["e1", "visit.deleted", "bill-draft"], ["", "visit.closed", "bill-draft"], ["e1:x", "visit.closed", "bill-draft"], ["e1", "visit.closed", "Bill Draft"],
    ["e1", "staff.requested", "bill-draft"], [null, "visit.closed", "bill-draft"]]) assert.throws(() => events.jobKey(...bad), TypeError, JSON.stringify(bad));
  assert.deepEqual(events.JOB_EVENTS, [...events.TRIGGER_EVENTS, events.STAFF_EVENT]);
  assert.equal(events.STAFF_EVENT, "staff.requested");
});

test("unit: a claim of a job whose worker died names the abandoned attempt; retries back off and stop at three (AC2, AC4)", () => {
  const running = { agentId: "visit-summary", status: "running", attempts: 1, claim: "old", leaseUntil: 100, queuedAt: 0, nextAt: 0 };
  assert.equal(jobs.claimJob(running, 99, 10), null, "a live lease is never taken");
  const taken = jobs.claimJob(running, 100, 10);
  assert.deepEqual([taken.status, taken.attempts, taken.abandonedAttempt, taken.leaseUntil], ["running", 2, 1, 110]);
  assert.notEqual(taken.claim, "old");
  const queued = jobs.claimJob({ ...running, status: "queued", nextAt: 50, abandonedAttempt: 1 }, 60, 10);
  assert.equal(queued.abandonedAttempt, undefined, "only a claim that takes over a dead worker's job names one");
  assert.deepEqual(jobs.failurePatch(1, 1000), { status: "queued", nextAt: 61_000 });
  assert.deepEqual(jobs.failurePatch(2, 1000), { status: "queued", nextAt: 301_000 });
  assert.deepEqual(jobs.failurePatch(3, 1000), { status: "failed" });
  assert.deepEqual(jobs.failurePatch(4, 1000), { status: "failed" });
});

test("unit: the visit shows each agent's latest run, 'draft failed — re-run', a switched-off agent, and the event on a draft (AC3, AC4, AC5)", () => {
  assert.equal(ui.runText({ agentId: "bill-draft", status: "failed" }), "Bill: draft failed — re-run");
  assert.equal(ui.runText({ agentId: "bill-draft", status: "skipped", reason: "agent_off" }), "Bill: not run — switched off");
  assert.equal(ui.runText({ agentId: "visit-summary", status: "drafted" }), "Visit summary: ready in the review queue");
  const runs = [
    { agentId: "bill-draft", status: "failed", queuedAt: "2026-12-26T10:00:00.000Z" },
    { agentId: "visit-summary", status: "drafted", queuedAt: "2026-12-26T10:00:01.000Z" },
    { agentId: "bill-draft", status: "queued", queuedAt: "2026-12-26T10:05:00.000Z" },
  ];
  assert.deepEqual(ui.latestRuns(runs).map((run) => [run.agentId, run.status]), [["bill-draft", "queued"], ["visit-summary", "drafted"]]);
  assert.equal(ui.draftTitle("bill-draft", "visit.closed"), "Bill draft (visit closed)");
  assert.equal(ui.draftTitle("owner-reminder", "followup.scheduled"), "Owner reminder draft (follow-up booked)");
  assert.equal(ui.draftTitle("visit-summary", "staff.requested"), "Visit summary draft (re-run by staff)");
  assert.equal(ui.draftTitle("visit-summary"), "Visit summary draft", "older drafts carry no event");
  assert.equal(ui.rerunLabel("bill-draft"), "Re-run bill draft");
});

test("unit (#257 AC1–AC3): an expired recovery lease keeps the original last attempt and its audit key", () => {
  const original = { status: "running", attempts: 3, claim: "original", leaseUntil: 100 };
  const recovery = jobs.claimJob(original, 100, 10);
  const owed = { attempt: 3, outcome: "failure", reason: "lease_expired" };
  assert.deepEqual(recovery.owedAudit, owed, "the claim persists the obligation before trying the append");
  assert.equal(jobs.claimJob(recovery, 109, 10), null);
  const takeover = jobs.claimJob(recovery, 110, 10);
  assert.notEqual(takeover.claim, recovery.claim);
  assert.deepEqual([takeover.attempts, takeover.abandonedAttempt, takeover.owedAudit], [3, 3, owed]);
  const released = { ...takeover, ...jobs.releasedPatch(takeover, 110, owed) };
  const retryAt = 110 + jobs.AUDIT_RETRY_MS;
  assert.deepEqual([released.attempts, released.claim, released.leaseUntil], [3, null, retryAt]);
  assert.equal(jobs.claimJob(released, retryAt - 1, 10), null);
  const retried = jobs.claimJob(released, retryAt, 10);
  const key = ({ owedAudit }) => jobs.attemptRequestId("triggered-job", owedAudit.attempt);
  assert.equal(key(retried), key(recovery));
  assert.notEqual(key(retried), jobs.attemptRequestId("other-job", 3));
});

// --- integration (fixtures in helpers/ma15.js) ----------------------------------------------------------------------
for (const [name, factory, skip] of ADAPTERS) {
  test(`integration (${name}): a close and a booked follow-up commit one job per (event, agent) with the change; a rolled-back change and a replayed request add none (AC1, AC5)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory);
    await assert.rejects(failingAtRequestRow(f.fixture).upsertVisit({ id: f.visitId, status: "closed", followUp: FOLLOW_UP }, { source: "ui", actor: DESK }), /synthetic fault/);
    assert.deepEqual(await f.rows(), [], "rolled back with the change");
    assert.equal((await f.first.listVisits()).find((v) => v.id === f.visitId).status, "in-treatment");

    const ctx = { source: "ui", actor: DESK, requestId: "req-57-close" };
    // The same request sent to both processes at once (a client retry racing the original): one commit, one replay.
    await Promise.all([f.first, f.second].map((store) => store.upsertVisit({ id: f.visitId, status: "closed", followUp: FOLLOW_UP }, ctx)));
    await f.first.upsertVisit({ id: f.visitId, status: "closed", followUp: FOLLOW_UP }, { source: "ui", actor: DESK }); // no transition, no event
    const change = (await f.first.listAuditEvents({ action: "visit.update" })).filter((e) => e.requestId === "req-57-close");
    assert.equal(change.length, 1);
    const expected = [["bill-draft", "visit.closed", "skipped", "agent_off"], ["owner-reminder", "followup.scheduled", "queued", null], ["visit-summary", "visit.closed", "queued", null]];
    const rows = (await f.rows()).sort((x, y) => x.data.agentId.localeCompare(y.data.agentId));
    assert.deepEqual(rows.map((r) => [r.data.agentId, r.data.event, r.data.status, r.data.reason ?? null]), expected);
    for (const r of rows) {
      assert.equal(r.id, events.jobKey(change[0].eventId, r.data.event, r.data.agentId), "keyed by the event that caused it");
      assert.equal(r.data.causationId, change[0].eventId);
    }
    assert.equal(await f.drain(), 2);
    assert.deepEqual(f.calls.sort(), ["owner-reminder", "visit-summary"], "the switched-off agent's event is recorded, never run");
  });

  test(`integration (${name}): two processes never run one job at once, and a worker that died after storing its draft is recovered with no second model call or proposal (AC2, AC4)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const { A, B, stored } = await crashAfterDraft(f);
    await f.due((await f.row("visit-summary")).id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"], "the recovered job adopts the stored draft instead of asking the model again");
    const drafts = await f.drafts(B.gate);
    assert.deepEqual(drafts.map((d) => [d.id, d.agent, d.event]), [[stored.id, "visit-summary", "visit.closed"]]);
    const job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.proposalId, job.attempts], ["drafted", stored.id, 2]);
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "lease_expired", "visit.closed"], ["success", "visit-summary", 2, null, "visit.closed"]]);
    assert.equal(await A.jobs.runOnce(), false);
  });

  test(`integration (${name}): a last attempt whose worker died after storing its draft is adopted, not failed (AC2, AC4)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const { B, stored } = await crashAfterDraft(f);
    await f.due((await f.row("visit-summary")).id, { leaseUntil: 0, attempts: 3 }); // as if this was the third attempt
    assert.equal(await B.jobs.runOnce(), true);
    const job = (await f.row("visit-summary")).data;
    assert.deepEqual([job.status, job.proposalId, job.attempts], ["drafted", stored.id, 3], "#257 AC2: adoption does not create attempt four");
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 3, "lease_expired", "visit.closed"]]);
    assert.deepEqual(f.calls, ["visit-summary"]);
  });

  test(`integration (${name}, #256 AC3): a worker that dies before its draft is stored is audited, and the next worker drafts once (AC2, AC4)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    let entered;
    const inside = new Promise((resolve) => { entered = resolve; });
    const A = processOver(f.first, { runModel: async () => { entered(); return new Promise(() => {}); } });
    const B = processOver(f.second, { runModel: f.runModel });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    A.jobs.runOnce().catch(() => {});
    await inside;
    const original = await f.row("visit-summary");
    await f.due(original.id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
    assert.deepEqual(f.calls, ["visit-summary"], "the new eligible attempt invokes the model once");
    assert.notEqual((await f.row("visit-summary")).data.runId, original.data.runId, "the new attempt has its own run");
    assert.deepEqual((await f.drafts(B.gate)).map((d) => [d.agent, d.event]), [["visit-summary", "visit.closed"]]);
    assert.deepEqual(await f.jobAudits(), [["failure", "visit-summary", 1, "lease_expired", "visit.closed"], ["success", "visit-summary", 2, null, "visit.closed"]]);
  });

  test(`integration (${name}): a re-run supersedes only that agent's pending draft and is tagged as a staff re-run (AC2, AC3)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory);
    await f.first.upsertVisit({ id: f.visitId, status: "closed", followUp: FOLLOW_UP }, { source: "ui", actor: DESK });
    await f.drain();
    const before = await f.drafts();
    assert.deepEqual(before.map((d) => [d.agent, d.event]), [["owner-reminder", "followup.scheduled"], ["visit-summary", "visit.closed"]]);
    const first = await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK });
    assert.deepEqual(await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK }), first, "one waiting re-run per agent and visit");
    await f.drain();
    const after = await f.drafts();
    assert.deepEqual(after.map((d) => [d.agent, d.event]), [["owner-reminder", "followup.scheduled"], ["visit-summary", "staff.requested"]]);
    assert.equal(after[0].id, before[0].id, "the other agent's draft is untouched");
    assert.notEqual(after[1].id, before[1].id);
    const terminal = (await f.first.listAuditEvents({ requestId: before[1].id })).filter((e) => e.action === "workflow.proposal_terminal");
    assert.deepEqual(terminal.map((e) => e.metadata.terminal), ["cancelled"], "the superseded draft can never apply");
    await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK });
    await f.drain();
    assert.equal((await f.drafts()).filter((d) => d.agent === "visit-summary").length, 1);
  });

  test(`integration (${name}): failures back off 1 and 5 minutes, stop after three audited attempts, and a re-run recovers (AC3, AC4)`, { skip, timeout: 60000 }, async (t) => {
    let healthy = false;
    const f = await clinicOver(t, factory, { enable: ["visit-summary"], model: (agentId) => { if (!healthy) throw new Error("provider"); return JSON.stringify(ANSWERS[agentId]); } });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    for (const gap of [60_000, 300_000]) {
      assert.equal(await f.a.jobs.runOnce(), true);
      const { id, data } = await f.row("visit-summary");
      assert.equal(data.status, "queued");
      assert.equal(data.nextAt - Date.parse(data.finishedAt), gap);
      assert.equal(await f.a.jobs.runOnce(), false, "waits out the backoff");
      await f.due(id, { nextAt: 0 });
    }
    assert.equal(await f.a.jobs.runOnce(), true);
    const { id, data } = await f.row("visit-summary");
    assert.equal(data.status, "failed");
    await f.due(id, { nextAt: 0 });
    assert.equal(await f.a.jobs.runOnce(), false, "a failed job is never retried by itself");
    assert.deepEqual(await f.jobAudits(), [1, 2, 3].map((n) => ["failure", "visit-summary", n, "agent_error", "visit.closed"]));
    assert.deepEqual(await f.drafts(), []);
    healthy = true;
    await f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK });
    await f.drain();
    assert.deepEqual((await f.drafts()).map((d) => [d.agent, d.event]), [["visit-summary", "staff.requested"]]);
    assert.deepEqual((await f.jobAudits()).at(-1), ["success", "visit-summary", 1, null, "staff.requested"]);
  });

  test(`integration (${name}): a switched-off agent's events are kept as skipped, nothing runs, and a re-run is refused (AC5)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: [] });
    await f.first.upsertVisit({ id: f.visitId, status: "closed", followUp: FOLLOW_UP }, { source: "ui", actor: DESK });
    assert.deepEqual((await f.rows()).map((r) => [r.data.agentId, r.data.status, r.data.reason]).sort(),
      [["bill-draft", "skipped", "agent_off"], ["owner-reminder", "skipped", "agent_off"], ["visit-summary", "skipped", "agent_off"]]);
    assert.equal(await f.drain(), 0);
    await assert.rejects(f.a.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: DESK }), { status: 409 });
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await f.drafts(), []);
    assert.deepEqual((await f.a.jobs.list(f.visitId)).map((run) => ui.runText(run)).sort(),
      ["Bill: not run — switched off", "Owner reminder: not run — switched off", "Visit summary: not run — switched off"]);
  });
}
