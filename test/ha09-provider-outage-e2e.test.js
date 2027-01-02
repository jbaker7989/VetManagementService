// #185 HA-09 end-to-end: staff sign-in, HTTP, SQLite, the background job worker and the review queue during a provider
// outage. Closing a visit while every provider is down queues the draft, the status route that drives the banner
// reports the outage, the job resumes by itself when the provider comes back, and the draft appears for review.
// The provider pool is the K1 stub; no model is called for real. Synthetic data only.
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
import { createProviderPoolStub } from "./helpers/providerPoolStub.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
const SUMMARY = { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." };
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"], ["vet-1", "veterinarian"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));

test("HA-09 end-to-end AC1/AC2: a visit closed during an outage drafts by itself once the provider is back, and the banner status follows", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }] });
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const roster = { list: async () => [{ id: "a", name: "Dr. Priya Nair", specialty: "General practice", staffId: "vet-1" }], listSync: () => [{ id: "a", name: "Dr. Priya Nair", staffId: "vet-1" }] };
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const pool = createProviderPoolStub();
  const prompts = [];
  const agentJobs = createAgentJobs({ evaluation: evidenceGate(temp.store), store: temp.store, state, approvals, workflow, roster, clinicId: "north", env: {}, providerPool: pool,
    runModel: async ({ agentId, prompt }) => pool.run(agentId, async () => { prompts.push(prompt); return JSON.stringify(SUMMARY); }) });
  const people = {};
  const closers = [];
  for (const { id } of MEMBERS) {
    const provider = await startOidcProvider({ subject: `oidc|${id}` });
    const app = await serve(createApp({ specialistGate: evidenceGate(temp.store), dataStore: temp.store, state, approvals, workflow, agentJobs, providerPool: pool, veterinarians: roster,
      env: clinicEnv({ issuer: provider.issuer, members: MEMBERS }), allowLoopbackOIDCForTests: true }));
    const headers = { ...await signIn(app.base, provider), ...JSON_HEADERS };
    const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
    people[id] = { send: async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; }, sessionId };
    closers.push(async () => { await app.close(); await provider.close(); });
  }
  const worker = startAgentWorker(agentJobs, { intervalMs: 10 });
  t.after(async () => { await worker.stop(); await approvals.cancelAll(); for (const close of closers) await close(); await temp.close(); });
  const until = async (check) => { for (let i = 0; i < 400; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out waiting"); };
  const { "admin-1": admin, "desk-1": desk, "vet-1": vet } = people;
  const runs = async () => (await desk.send("GET", "/api/visits/v-1/agent-runs")).body;

  assert.equal((await admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  assert.deepEqual((await desk.send("GET", "/api/agents/status")).body.available, true, "no banner while a provider serves");

  pool.down();
  for (const who of [desk, vet, admin]) assert.equal((await who.send("GET", "/api/agents/status")).body.available, false, "the banner shows for every staff role");
  await temp.store.upsertVisit({ id: "v-1", status: "closed" }, { source: "ui", actor: { type: "staff", id: "desk-1", clinicId: "north", role: "staff" } });
  const deferred = await until(async () => (await runs()).find((run) => run.status === "deferred"));
  assert.deepEqual([deferred.agentId, deferred.attempts], ["visit-summary", 0]);
  assert.equal(prompts.length, 0, "nothing was sent to a model");
  assert.equal((await desk.send("GET", "/api/patients")).status, 200, "deterministic screens keep working");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await runs()).find((run) => run.agentId === "visit-summary").status, "deferred", "it waits instead of failing");

  pool.up();
  assert.equal((await desk.send("GET", "/api/agents/status")).body.available, true, "the banner clears");
  const draft = await until(async () => (await desk.send("GET", `/api/actions?sessionId=${desk.sessionId}`)).body.find((d) => d.agent === "visit-summary"));
  assert.equal(draft.source, "agent");
  assert.equal(prompts.length, 1);
  const done = (await runs()).find((run) => run.agentId === "visit-summary");
  assert.deepEqual([done.status, done.attempts], ["drafted", 1]);
  assert.equal((await vet.send("POST", `/api/actions/${draft.id}/approve`, { sessionId: vet.sessionId })).status, 200);
  assert.equal((await temp.store.listVisits()).find((v) => v.id === "v-1").visitSummary.reason, "Rex was limping.");
  const [event] = await temp.store.listAuditEvents({ action: "agent.job_deferred" });
  assert.equal(event.metadata.reason, "provider_unavailable");
});
