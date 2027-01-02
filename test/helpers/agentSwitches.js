// #58 MA-16 fixture: one clinic ("north" unless given) with a real SQLite authority, durable state, the approval gate,
// the agent job runner and, when asked, the HTTP app with OIDC-signed-in staff. Synthetic data, scripted models.
import { createApp } from "../../server.js";
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createDurableState } from "../../lib/durableState.js";
import { createWorkflowAudit } from "../../lib/workflowAudit.js";
import { createAgentJobs, startAgentWorker } from "../../lib/agents/jobs.js";
import { createTempStore } from "./app.js";
import { call, clinicEnv, serve, signIn } from "./audit-history.js";
import { startOidcProvider } from "./oidc-provider.js";
import { evidenceGate } from "./specialistEvidence.js";

export const ANSWERS = {
  "bill-draft": { lines: [{ code: "EXAM", quantity: 1, source: "treatment:0" }], unmatched: [] },
  "visit-summary": { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." },
  "owner-reminder": { message: "Hi Sam, Rex is due for his recheck on {date}." },
  triage: { level: "soon", specialty: "General practice", quote: "limping", reasons: "Lameness reported by the owner." },
};
export const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"], ["vet-1", "veterinarian"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));
const FEES = [{ code: "EXAM", description: "Exam fee", type: "vet-fee", price: 65 }];
const ROSTER = [{ id: "a", name: "Dr. Priya Nair", specialty: "General practice", staffId: "vet-1" }];
const JSON_HEADERS = { "Content-Type": "application/json" };

export const staff = (id, role, clinicId = "north") => ({ type: "staff", id, clinicId, role });

// runModel(agentId, prompt) may be given to script the model; it defaults to ANSWERS.
// killSwitch: a function read by the store and the app's env flag (the process kill switch is environment-only).
export async function switchClinic(t, { clinicId = "north", http = false, killSwitch = false, runModel, now } = {}) {
  const temp = await createTempStore({
    patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] },
      { id: "v-2", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }],
    storeOptions: { agentKillSwitch: () => killSwitch },
  });
  await temp.store.bindClinic(clinicId);
  const service = { type: "system", id: "agent", clinicId, role: "service" };
  const state = createDurableState({ authority: temp.store.authority, ...(now ? { now } : {}) });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const roster = { list: async () => ROSTER, listSync: () => ROSTER };
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const calls = [];
  const env = killSwitch ? { VET_AGENTS_KILL_SWITCH: "true" } : {};
  // #163: every draft agent has recorded evidence on the test model, read by the real gate (worker and admin route).
  const evaluation = evidenceGate(temp.store);
  const make = () => createAgentJobs({ evaluation, store: temp.store, state, approvals, workflow, roster, clinicId, env, feeSchedule: async () => FEES, ...(now ? { now } : {}),
    runModel: async ({ agentId, prompt }) => { calls.push(agentId); return runModel ? runModel(agentId, prompt) : JSON.stringify(ANSWERS[agentId]); } });
  const jobs = make();
  const people = {};
  const closers = [];
  if (http) {
    for (const { id } of MEMBERS) {
      const provider = await startOidcProvider({ subject: `oidc|${id}` });
      const app = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, agentJobs: jobs, specialistGate: evaluation, veterinarians: roster,
        env: { ...clinicEnv({ clinicId, issuer: provider.issuer, members: MEMBERS }), ...env }, allowLoopbackOIDCForTests: true }));
      const headers = { ...await signIn(app.base, provider), ...JSON_HEADERS };
      const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
      people[id] = { sessionId, send: async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; } };
      closers.push(async () => { await app.close(); await provider.close(); });
    }
  }
  // Producers (background agent workers) are started through the fixture so its one teardown can stop and await them
  // before anything they write to is cancelled, closed or deleted. A worker stopped by a later t.after hook would run
  // after this one, while the directory is being removed (ENOTEMPTY).
  const workers = [];
  const startWorker = (options = {}) => { const worker = startAgentWorker(jobs, { intervalMs: 10, ...options }); workers.push(worker); return worker; };
  t.after(async () => {
    await Promise.all(workers.map((worker) => worker.stop()));
    await approvals.cancelAll();
    for (const close of closers) await close();
    await temp.close();
  });
  const drain = async (worker = jobs) => { let n = 0; while (await worker.runOnce()) if (++n > 50) throw new Error("runaway"); return n; };
  const save = (fields) => temp.store.upsertVisit(fields, { source: "ui", actor: staff("desk-1", "staff", clinicId) });
  const drafts = async () => approvals.listForStaff("none", async (id) => id.startsWith("agent:"));
  const runs = async (visitId = "v-1") => jobs.list(visitId);
  const set = (agentId, value, reason = "incident", actor = staff("admin-1", "admin", clinicId)) => temp.store.setAgentState(agentId, value, { actor, reason });
  const switchEvents = () => temp.store.listAuditEvents({ action: "agent.switch" });
  return { ...temp, clinicId, state, approvals, workflow, jobs, make, calls, people, drain, save, drafts, runs, set, switchEvents, startWorker };
}

export const until = async (check, { tries = 400, ms = 10 } = {}) => {
  for (let i = 0; i < tries; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, ms)); }
  throw new Error("timed out waiting");
};
