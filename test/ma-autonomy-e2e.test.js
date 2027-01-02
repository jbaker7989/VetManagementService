// End-to-end for MA-15, MA-16 and MA-18..MA-21: staff sign-in, HTTP, SQLite, the background worker and the review queue.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { createAgentJobs, startAgentWorker } from "../lib/agents/jobs.js";
import { runSpecialistModel } from "../lib/agents/specialistSession.js";
import { createTempStore } from "./helpers/app.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
const ANSWERS = {
  "bill-draft": { lines: [{ code: "EXAM", quantity: 1, source: "treatment:0" }], unmatched: [] },
  "visit-summary": { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." },
  "owner-reminder": { message: "Hi Sam, Rex is due for his recheck on {date}." },
  triage: { level: "soon", specialty: "General practice", quote: "limping", reasons: "Lameness reported by the owner." },
};
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"], ["vet-1", "veterinarian"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));

async function clinic(t) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }] });
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const roster = { list: async () => [{ id: "a", name: "Dr. Priya Nair", specialty: "General practice", staffId: "vet-1" }], listSync: () => [{ id: "a", name: "Dr. Priya Nair", staffId: "vet-1" }] };
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const prompts = [];
  const agentJobs = createAgentJobs({ evaluation: evidenceGate(temp.store), store: temp.store, state, approvals, workflow, roster, clinicId: "north", env: {}, runModel: async ({ agentId, prompt }) => { prompts.push(prompt); return JSON.stringify(ANSWERS[agentId]); } });
  const people = {};
  const closers = [];
  for (const { id } of MEMBERS) {
    const provider = await startOidcProvider({ subject: `oidc|${id}` });
    const app = await serve(createApp({ specialistGate: evidenceGate(temp.store), dataStore: temp.store, state, approvals, workflow, agentJobs, veterinarians: roster, env: clinicEnv({ issuer: provider.issuer, members: MEMBERS }), allowLoopbackOIDCForTests: true }));
    const headers = { ...await signIn(app.base, provider), ...JSON_HEADERS };
    const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
    people[id] = { send: async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; }, sessionId };
    closers.push(async () => { await app.close(); await provider.close(); });
  }
  const worker = startAgentWorker(agentJobs, { intervalMs: 10 });
  t.after(async () => { await worker.stop(); await approvals.cancelAll(); for (const close of closers) await close(); await temp.close(); });
  const queue = async (who) => (await people[who].send("GET", `/api/actions?sessionId=${people[who].sessionId}`)).body;
  const until = async (check) => { for (let i = 0; i < 400; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out waiting"); };
  return { ...temp, people, prompts, queue, until, save: (fields) => temp.store.upsertVisit(fields, { source: "ui", actor: { type: "staff", id: "desk-1", clinicId: "north", role: "staff" } }),
    decide: (who, action, decision = "approve") => people[who].send("POST", `/api/actions/${action.id}/${decision}`, { sessionId: people[who].sessionId }),
    visit: async (id = "v-1") => (await temp.store.listVisits()).find((v) => v.id === id) };
}

test("MA-15/16/18/19 end-to-end: an admin turns agents on, closing a visit drafts by itself, and the right people approve", async (t) => {
  const f = await clinic(t);
  const { "admin-1": admin, "desk-1": desk } = f.people;
  assert.equal((await desk.send("PUT", "/api/agents/bill-draft", { state: "on", reason: "testing" })).status, 403);
  for (const id of ["bill-draft", "visit-summary"]) assert.equal((await admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
  assert.deepEqual((await desk.send("GET", "/api/agents")).body.agents.filter((a) => a.enabled).map((a) => a.id), ["bill-draft", "visit-summary"]);
  await f.save({ id: "v-1", status: "closed" });
  const drafts = await f.until(async () => { const q = await f.queue("desk-1"); return q.length === 2 && q; });
  const [bill, summary] = ["bill-draft", "visit-summary"].map((agent) => drafts.find((d) => d.agent === agent));
  assert.equal(bill.source, "agent");
  assert.equal((await f.visit()).visitSummary, undefined);
  assert.equal((await f.decide("desk-1", summary)).status, 403);
  assert.equal((await f.decide("desk-1", bill)).status, 200);
  assert.equal((await f.decide("vet-1", summary)).status, 200);
  const visit = await f.visit();
  assert.equal(visit.totalCost, 71.5);
  assert.equal(visit.visitSummary.reason, "Rex was limping.");
  const change = (await f.store.listAuditEvents({ action: "visit.update" })).at(-1);
  assert.deepEqual([change.initiator.id, change.reviewer.id], ["agent-workflow", "vet-1"], "the log says a machine wrote it and who approved it");
});
test("MA-20/21 end-to-end: check-in and follow-up drafts, a staff re-run, and rejection saves nothing", async (t) => {
  const f = await clinic(t);
  const { "admin-1": admin, "desk-1": desk } = f.people;
  assert.equal((await desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "triage" })).status, 409, "off by default");
  for (const id of ["triage", "owner-reminder"]) await admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" });
  await f.save({ id: "v-1", followUp: { scheduled: true, date: "2027-01-05T15:00:00.000Z", reason: "Recheck leg" } });
  const reminder = await f.until(async () => (await f.queue("desk-1")).find((d) => d.agent === "owner-reminder"));
  assert.match(reminder.notes.join(), /not sent/);
  assert.equal((await f.decide("desk-1", reminder, "reject")).status, 200);
  assert.equal((await f.visit()).ownerReminder, undefined);
  assert.equal((await desk.send("POST", "/api/visits/v-1/agent-runs", { agentId: "triage" })).status, 202);
  const triage = await f.until(async () => (await f.queue("desk-1")).find((d) => d.agent === "triage"));
  assert.equal((await f.decide("desk-1", triage)).status, 200);
  assert.equal((await f.visit()).triage.level, "soon");
  assert.ok((await desk.send("GET", "/api/visits/v-1/agent-runs")).body.some((run) => run.agentId === "triage" && run.status === "drafted"));
  assert.equal((await desk.send("POST", "/api/visits/nope/agent-runs", { agentId: "triage" })).status, 404);
});
test("MA-15 end-to-end: the deployment switch is strict and needs a pinned model", () => {
  const load = (env) => spawnSync(process.execPath, ["--input-type=module", "-e", "const m = await import('./lib/agentSession.js'); console.log(m.agentJobs !== null); process.exit(0)"],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", env: { ...process.env, VET_DATA_DIR: "", VET_CLINIC_ID: "", VET_AUTONOMOUS_AGENTS: "", VET_AGENT_PROVIDER: "", VET_AGENT_MODEL: "", ...env } });
  assert.match(load({}).stdout, /false/);
  assert.match(load({ VET_AUTONOMOUS_AGENTS: "yes" }).stderr, /must be "true" or "false"/);
  assert.match(load({ VET_AUTONOMOUS_AGENTS: "true" }).stderr, /requires VET_AGENT_PROVIDER/);
  assert.match(load({ VET_AUTONOMOUS_AGENTS: "true", VET_AGENT_PROVIDER: "p", VET_AGENT_MODEL: "m" }).stdout, /true/);
});
test("MA-15 integration: the specialist runner enforces its budget and reports provider failures", async () => {
  const fake = (events) => async () => { let listen; return { subscribe(fn) { listen = fn; return () => {}; }, async prompt() { events.forEach((e) => listen(e)); }, async abort() {}, dispose() {} }; };
  const text = { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "{}" } };
  const end = (message) => ({ type: "message_end", message: { role: "assistant", stopReason: "stop", ...message } });
  const run = (events) => runSpecialistModel({ agentId: "triage", prompt: "x" }, { sessionFactory: fake(events) });
  assert.equal(await run([text, end({})]), "{}");
  await assert.rejects(run([text, end({ usage: { totalTokens: 1e6 } })]), { code: "BUDGET_EXCEEDED" });
  await assert.rejects(run([end({ stopReason: "error" })]), /model request failed/);
});
