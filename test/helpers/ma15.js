// #57 MA-15 test fixtures: two "processes" (each its own durable state, workflow audit, approval gate and job runner)
// over one clinic authority on SQLite or PostgreSQL 16, with seams to make one of them die at chosen points.
import assert from "node:assert/strict";
import { createDurableState } from "../../lib/durableState.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createWorkflowAudit } from "../../lib/workflowAudit.js";
import { createStore } from "../../lib/store.js";
import * as jobs from "../../lib/agents/jobs.js";
import { JOBS_TABLE } from "../../lib/agents/jobRecords.js";
import { DESK, twoProcesses } from "./durableAdapters.js";
import { evidenceGate } from "./specialistEvidence.js";

export const ADMIN = { type: "staff", id: "admin-1", clinicId: null, role: "admin" };
export const EXEC = { type: "system", id: "agent", clinicId: null, role: "service" };
export const PATIENT = { name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } };
export const VISIT = { status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] };
export const FOLLOW_UP = { scheduled: true, date: "2027-01-05T15:00:00.000Z", reason: "Recheck leg" };
export const ANSWERS = {
  "visit-summary": { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." },
  "owner-reminder": { message: "Hi Sam, Rex is due for his recheck on {date}." },
};

// One process: its own durable state, workflow audit, approval gate and job runner over one store.
// wrapState / wrapStore change only what the job runner sees; wrapWorkflow and wrapGateState change the gate's too.
export function processOver(store, { runModel, wrapState = (state) => state, wrapStore = (s) => s, wrapWorkflow = (w) => w, wrapGateState = (state) => state } = {}) {
  const state = createDurableState({ authority: store.authority });
  const workflow = wrapWorkflow(createWorkflowAudit({ dataStore: store, executor: EXEC }));
  const gate = createApprovalGate({ store, state: wrapGateState(state), workflow, diagnostics: () => {} });
  const runner = jobs.createAgentJobs({ evaluation: evidenceGate(store), store: wrapStore(store), state: wrapState(state), approvals: gate, workflow, roster: { list: async () => [] }, feeSchedule: async () => [],
    env: {}, runModel, diagnostics: () => {} });
  return { store, state, gate, workflow, jobs: runner };
}

export async function clinicOver(t, factory, { enable = ["visit-summary", "owner-reminder"], model } = {}) {
  const { fixture, first, second } = await twoProcesses(t, factory);
  const calls = [];
  const runModel = async ({ agentId }) => { calls.push(agentId); if (model) return model(agentId, calls.length); return JSON.stringify(ANSWERS[agentId]); };
  const patient = await first.upsertPatient(PATIENT, { source: "ui", actor: DESK });
  const visit = await first.upsertVisit({ ...VISIT, patientId: patient.id }, { source: "ui", actor: DESK });
  for (const id of enable) await first.setAgentState(id, "on", { actor: ADMIN, reason: "testing" });
  const a = processOver(first, { runModel });
  const drafts = async (gate = a.gate) => (await gate.listForStaff("none", async (id) => id.startsWith("agent:"))).sort((x, y) => x.agent.localeCompare(y.agent));
  const rows = async () => (await a.state.list(JOBS_TABLE, { anyAge: true })).filter((row) => row.data.visitId === visit.id);
  const row = async (agentId) => (await rows()).filter((r) => r.data.agentId === agentId).sort((x, y) => x.data.queuedAt - y.data.queuedAt).at(-1);
  // Moves a job's lease or backoff into the past, on whichever clock the adapter uses.
  const due = (id, fields) => a.state.transition(JOBS_TABLE, id, (job) => ({ data: { ...job, ...fields } }));
  const jobAudits = async () => (await first.listAuditEvents({ action: "agent.job" })).map((e) => [e.outcome, e.metadata.fromAgent, e.metadata.attempt, e.metadata.reason ?? null, e.metadata.agentEvent ?? null]);
  const drain = async (worker = a.jobs) => { let n = 0; while (await worker.runOnce()) if (++n > 20) throw new Error("runaway"); return n; };
  return { t, fixture, first, second, visitId: visit.id, a, calls, runModel, drafts, rows, row, due, jobAudits, drain };
}

// A store over the same authority whose write transactions fail at the request row, the last write in commitChangeIn
// (after the job rows): the real database must roll every row back.
export function failingAtRequestRow(fixture) {
  const authority = Object.create(fixture.authority);
  authority.write = (fn, hooks) => fixture.authority.write((tx) => fn(new Proxy(tx, {
    get: (target, key) => (key === "putRequest" ? async () => { throw new Error("synthetic fault after the job rows"); }
      : typeof target[key] === "function" ? target[key].bind(target) : target[key]),
  })), hooks);
  return createStore({ patientsPath: `${fixture.directory}/patients.json`, visitsPath: `${fixture.directory}/visits.json`, authority });
}

// Process A takes the job; its model call waits until process B has tried to claim it; then every job-row write and
// attempt audit of A fails, as if A died between storing its draft and finishing the attempt. Returns once the draft is durable.
export async function crashAfterDraft(f) {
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
    // Its attempt audit is never written either (#57: that audit comes before the job row moves).
    wrapStore: (store) => Object.assign(Object.create(store), { appendAuditEvent: async (input, options) => {
      if (crashed && input.action === "agent.job") throw new Error("process died");
      return store.appendAuditEvent(input, options);
    } }),
  });
  const B = processOver(f.second, { runModel: f.runModel });
  await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
  const running = A.jobs.runOnce();
  await inside;
  assert.equal(await B.jobs.runOnce(), false, "the job is held under A's lease");
  release();
  await running.catch(() => {}); // A stops there; nothing it does after this point is durable
  const [stored] = await f.drafts(B.gate);
  assert.ok(stored, "A's draft was stored");
  await A.gate.whenRecorded(stored.id);
  assert.equal((await f.row("visit-summary")).data.status, "running");

  return { A, B, stored };
}
