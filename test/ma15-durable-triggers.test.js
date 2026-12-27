// #57 MA-15: durable event triggers and on-demand re-run. Unit tests, and integration tests over the real SQLite and
// PostgreSQL 16 authorities (VET_PG_TEST_URL): two "processes" (two stores over one clinic authority), a real
// transaction rolled back after its job rows were written, a worker that dies after storing its draft, bounded retries
// and a switched-off agent. Lease lapse and backoff are moved on in the job row itself, so the database clock is never
// faked. Synthetic data and scripted models only.
import test from "node:test";
import assert from "node:assert/strict";
import { createDurableState } from "../lib/durableState.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createStore } from "../lib/store.js";
import * as jobs from "../lib/agents/jobs.js";
import * as events from "../lib/agents/events.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import * as ui from "../public/agents.js";
import { ADAPTERS, DESK, twoProcesses } from "./helpers/durableAdapters.js";

const ADMIN = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
const EXEC = { type: "system", id: "agent", clinicId: null, role: "service" };
const PATIENT = { name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } };
const VISIT = { status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] };
const FOLLOW_UP = { scheduled: true, date: "2027-01-05T15:00:00.000Z", reason: "Recheck leg" };
const ANSWERS = {
  "visit-summary": { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." },
  "owner-reminder": { message: "Hi Sam, Rex is due for his recheck on {date}." },
};

// --- unit ---------------------------------------------------------------------------------------------------------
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

// --- integration --------------------------------------------------------------------------------------------------
// One process: its own durable state, workflow audit, approval gate and job runner over one store.
function processOver(store, { runModel, wrapState = (state) => state } = {}) {
  const state = createDurableState({ authority: store.authority });
  const workflow = createWorkflowAudit({ dataStore: store, executor: EXEC });
  const gate = createApprovalGate({ store, state, workflow, diagnostics: () => {} });
  const runner = jobs.createAgentJobs({ store, state: wrapState(state), approvals: gate, workflow, roster: { list: async () => [] }, feeSchedule: async () => [],
    env: {}, runModel, diagnostics: () => {} });
  return { store, state, gate, workflow, jobs: runner };
}

async function clinicOver(t, factory, { enable = ["visit-summary", "owner-reminder"], model } = {}) {
  const { fixture, first, second } = await twoProcesses(t, factory);
  const calls = [];
  const runModel = async ({ agentId }) => { calls.push(agentId); if (model) return model(agentId, calls.length); return JSON.stringify(ANSWERS[agentId]); };
  const patient = await first.upsertPatient(PATIENT, { source: "ui", actor: DESK });
  const visit = await first.upsertVisit({ ...VISIT, patientId: patient.id }, { source: "ui", actor: DESK });
  for (const id of enable) await first.setAgentSwitch(id, true, { actor: ADMIN });
  const a = processOver(first, { runModel });
  const drafts = async (gate = a.gate) => (await gate.listForStaff("none", async (id) => id.startsWith("agent:"))).sort((x, y) => x.agent.localeCompare(y.agent));
  const rows = async () => (await a.state.list(JOBS_TABLE, { anyAge: true })).filter((row) => row.data.visitId === visit.id);
  const row = async (agentId) => (await rows()).filter((r) => r.data.agentId === agentId).sort((x, y) => x.data.queuedAt - y.data.queuedAt).at(-1);
  // Moves a job's lease or backoff into the past, on whichever clock the adapter uses.
  const due = (id, fields) => a.state.transition(JOBS_TABLE, id, (job) => ({ data: { ...job, ...fields } }));
  const jobAudits = async () => (await first.listAuditEvents({ action: "agent.job" })).map((e) => [e.outcome, e.metadata.fromAgent, e.metadata.attempt, e.metadata.reason ?? null, e.metadata.agentEvent ?? null]);
  const drain = async (worker = a.jobs) => { let n = 0; while (await worker.runOnce()) if (++n > 20) throw new Error("runaway"); return n; };
  return { fixture, first, second, visitId: visit.id, a, calls, runModel, drafts, rows, row, due, jobAudits, drain };
}

// A store over the same authority whose write transactions fail at the request row, the last write in commitChangeIn
// (after the job rows): the real database must roll every row back.
function failingAtRequestRow(fixture) {
  const authority = Object.create(fixture.authority);
  authority.write = (fn, hooks) => fixture.authority.write((tx) => fn(new Proxy(tx, {
    get: (target, key) => (key === "putRequest" ? async () => { throw new Error("synthetic fault after the job rows"); }
      : typeof target[key] === "function" ? target[key].bind(target) : target[key]),
  })), hooks);
  return createStore({ patientsPath: `${fixture.directory}/patients.json`, visitsPath: `${fixture.directory}/visits.json`, authority });
}

// Process A takes the job; its model call waits until process B has tried to claim it; then every job-row write of A
// fails, as if A died between storing its draft and marking the job done. Returns once the draft is durable.
async function crashAfterDraft(f) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let crashed = false;
  let entered;
  const inside = new Promise((resolve) => { entered = resolve; });
  // Process A: its model call waits for the test; after that, every job-row write fails, as if the process died
  // between storing the draft and marking the job done.
  const A = processOver(f.first, {
    runModel: async (input) => { entered(); await held; crashed = true; return f.runModel(input); },
    wrapState: (state) => ({ ...state, transition: async (table, id, fn) => { if (crashed && table === JOBS_TABLE) throw new Error("process died"); return state.transition(table, id, fn); } }),
  });
  const B = processOver(f.second, { runModel: f.runModel });
  await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
  const running = A.jobs.runOnce();
  await inside;
  assert.equal(await B.jobs.runOnce(), false, "the job is held under A's lease");
  release();
  await assert.rejects(running, /process died/);
  const [stored] = await f.drafts(B.gate);
  assert.ok(stored, "A's draft was stored");
  await A.gate.whenRecorded(stored.id);
  assert.equal((await f.row("visit-summary")).data.status, "running");

  return { A, B, stored };
}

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
    assert.deepEqual([job.status, job.proposalId], ["drafted", stored.id]);
    assert.deepEqual((await f.jobAudits())[0], ["failure", "visit-summary", 3, "lease_expired", "visit.closed"]);
    assert.deepEqual(f.calls, ["visit-summary"]);
  });

  test(`integration (${name}): a worker that dies before its draft is stored is audited, and the next worker drafts once (AC2, AC4)`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    let entered;
    const inside = new Promise((resolve) => { entered = resolve; });
    const A = processOver(f.first, { runModel: async () => { entered(); return new Promise(() => {}); } });
    const B = processOver(f.second, { runModel: f.runModel });
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    A.jobs.runOnce().catch(() => {});
    await inside;
    await f.due((await f.row("visit-summary")).id, { leaseUntil: 0 });
    assert.equal(await B.jobs.runOnce(), true);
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
