// #56 MA-14 end-to-end: staff sign in over OIDC and HTTP, an admin switches agents on, and closing a visit runs the
// real background job worker over SQLite. A fixture registry declares hand-off pairs. The deterministic model stand-in
// asks for the same hand-offs a model with a hand-off tool would: an allowed hop, an unlisted pair, a cycle,
// a depth-3 hop and a hung callee. Staff get the draft; the admin conversation API shows the hop tree.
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
import { handoffRegistry } from "./helpers/handoffRegistry.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
const SUMMARY = { reason: "Rex was limping.", findings: "The vet found a sore leg.", treatment: "Rex had a full exam.", whenToCall: "Call us if Rex seems worse." };
const BILL = { lines: [{ code: "EXAM", quantity: 1, source: "treatment:0" }], unmatched: [] };
const MEMBERS = [["admin-1", "admin"], ["desk-1", "staff"]].map(([id, role]) => ({ sub: `oidc|${id}`, id, role }));

test("56 e2e AC1-AC5 / 254 e2e AC1/AC4: authenticated visit close drives a bounded hop tree under the workflow identity", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee", phone: "555-0100" } }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }] });
  const closers = []; // one ordered teardown: worker, approvals, servers, then the store (as test/ma-autonomy-e2e.test.js)
  t.after(async () => { for (const close of closers.reverse()) await close(); });
  closers.push(() => temp.close());
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const roster = { list: async () => [], listSync: () => [] };
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  const registry = handoffRegistry(t, { timeoutMs: { "bill-draft": 2000 } }); // the hung hop's own timer; generous so load cannot fail the fast hop
  const outcomes = [];
  let billCalls = 0;
  const attempt = async (next, callee, content) => {
    try { const reply = await next(callee, content); outcomes.push(`${callee}:ok`); return reply.text; }
    catch (error) { outcomes.push(`${callee}:${error.reason}`); return null; }
  };
  // Stand-in for the model only. Top-level bill-draft jobs (depth 1) answer directly.
  const exposed = new Set();
  const modelCalls = [];
  const runModel = async (args) => {
    const { agentId, depth, handoff, signal } = args;
    modelCalls.push(agentId);
    // #254: the model runner gets no identity evidence it could alter between root and hop. Tampering with what it
    // was given must change nothing that is logged or authorized.
    for (const key of Object.keys(args)) exposed.add(key);
    Object.assign(args, { initiator: { type: "staff", id: "vet-9", role: "veterinarian", clinicId: "north" }, runId: "forged" });
    if (agentId === "visit-summary") {
      await attempt(handoff, "rx-recommendation", "Check a prescription.");
      await attempt(handoff, "bill-draft", "List the billable services for this visit.");
      await attempt(handoff, "owner-reminder", "Remind the owner.");
      await attempt(handoff, "bill-draft", "Again, slowly.");
      return JSON.stringify(SUMMARY);
    }
    if (agentId === "bill-draft" && depth === 2) {
      billCalls++;
      if (billCalls === 1) {
        await attempt(handoff, "visit-summary", "Loop back.");
        await attempt(handoff, "triage", "Go deeper.");
        return JSON.stringify(BILL);
      }
      await new Promise((resolve) => { signal.addEventListener("abort", resolve); }); // hangs until its hop times out
      return "late";
    }
    return JSON.stringify(BILL);
  };
  const agentJobs = createAgentJobs({ store: temp.store, state, approvals, workflow, roster, clinicId: "north", env: {}, registry, runModel });
  const people = {};
  for (const { id } of MEMBERS) {
    const provider = await startOidcProvider({ subject: `oidc|${id}` });
    const app = await serve(createApp({ dataStore: temp.store, state, approvals, workflow, agentJobs, veterinarians: roster, env: clinicEnv({ issuer: provider.issuer, members: MEMBERS }), allowLoopbackOIDCForTests: true }));
    const headers = { ...await signIn(app.base, provider), ...JSON_HEADERS };
    const { sessionId } = JSON.parse((await call(app.base, "/api/session", { method: "POST", headers, body: {} })).body);
    people[id] = { sessionId, send: async (method, route, body) => { const r = await call(app.base, route, { method, headers, ...(body ? { body } : {}) }); return { status: r.status, body: r.body ? JSON.parse(r.body) : null }; } };
    closers.push(async () => { await app.close(); await provider.close(); });
  }
  const worker = startAgentWorker(agentJobs, { intervalMs: 10 });
  closers.push(async () => { await worker.stop(); await approvals.cancelAll(); });
  const until = async (check) => { for (let i = 0; i < 800; i++) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out waiting"); };
  const { "admin-1": admin, "desk-1": desk } = people;

  for (const id of ["visit-summary", "bill-draft"]) assert.equal((await admin.send("PUT", `/api/agents/${id}`, { state: "on", reason: "testing" })).status, 200);
  const queue = async () => (await desk.send("GET", `/api/actions?sessionId=${desk.sessionId}`)).body;
  const decided = approvals.propose(desk.sessionId, "upsert_visit", { id: "v-1", status: "closed" }, "chat",
    { type: "staff", id: "desk-1", clinicId: "north", role: "staff" });
  const action = await until(async () => (await queue()).find((item) => item.tool === "upsert_visit"));
  assert.equal((await desk.send("POST", `/api/actions/${action.id}/approve`, { sessionId: desk.sessionId })).status, 200);
  assert.equal((await decided).approved, true);
  const summary = await until(async () => (await queue()).find((draft) => draft.agent === "visit-summary"));
  assert.deepEqual([summary.source, summary.event], ["agent", "visit.closed"]);
  assert.deepEqual(outcomes, ["rx-recommendation:initiator_not_permitted", "visit-summary:cycle", "triage:depth_exceeded", "bill-draft:ok", "owner-reminder:pair_not_allowed", "bill-draft:timeout"]);
  assert.ok(!modelCalls.includes("rx-recommendation"));

  // AC3: the admin conversation viewer API returns the tree; staff cannot read it.
  const conversations = (await admin.send("GET", "/api/audit/agent-conversations?limit=20")).body.items;
  const conversation = conversations.find((c) => c.toAgent === "visit-summary");
  const page = await admin.send("GET", `/api/audit/agent-messages?conversationId=${conversation.conversationId}&limit=100`);
  assert.equal(page.status, 200);
  assert.equal(page.body.chain.ok, true);
  const rows = page.body.items;
  const request = rows.find((r) => r.kind === "request" && r.toAgent === "visit-summary");
  assert.deepEqual([request.depth, request.parentMessageId], [1, null]);
  const hops = rows.filter((r) => r.kind === "request" && r.fromAgent === "visit-summary");
  assert.deepEqual(hops.map((r) => [r.toAgent, r.depth, r.parentMessageId]), [["bill-draft", 2, request.messageId], ["bill-draft", 2, request.messageId]]);
  assert.deepEqual(rows.filter((r) => r.parentMessageId === hops[1].messageId).map((r) => [r.kind, r.content]), [["error", "The bill-draft hand-off timed out."]], "AC5: the timed-out hop is recorded");
  assert.ok(rows.every((r) => r.runId === conversation.runId && r.initiator.id === "agent-workflow"), "AC4: one run, one trusted initiator");
  assert.ok(!rows.some((r) => ["owner-reminder", "rx-recommendation", "triage"].includes(r.toAgent)) && !rows.some((r) => r.fromAgent === "bill-draft" && r.toAgent === "visit-summary" && r.kind === "request"), "AC1/AC2: refused hops were never sent");
  assert.equal((await desk.send("GET", `/api/audit/agent-messages?conversationId=${conversation.conversationId}`)).status, 403);

  // AC1: every refusal is in the audit log with its closed-vocabulary reason and the run's identity.
  const refusals = await temp.store.listAuditEvents({ action: "agent.handoff_refused" });
  assert.deepEqual(refusals.map((e) => e.metadata.reason).sort(), ["cycle", "depth_exceeded", "initiator_not_permitted", "pair_not_allowed"]);
  assert.ok(refusals.every((e) => e.runId === conversation.runId && e.outcome === "denied" && e.clinicId === "north"));
  // #254 through the normal entry: read the workflow snapshot from every hop and refusal after the scripted model ran.
  assert.deepEqual([...exposed].sort(), ["agentId", "depth", "handoff", "meter", "prompt", "signal"]);
  const expected = { type: "system", id: "agent-workflow", clinicId: "north", role: "service" };
  for (const { initiator, runId } of [...rows, ...refusals]) assert.deepEqual([initiator, runId], [expected, conversation.runId]);
  assert.notEqual(conversation.runId, "forged");
});

// One clinic bound to "north" with the summary agent on, and a job worker whose workflow identity carries workerClinic.
async function boundWorker(t, workerClinic) {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Rex", species: "dog", owner: { name: "Sam Lee" } }],
    visits: [{ id: "v-1", patientId: "p-1", status: "in-treatment", reasonForVisit: "limping", diagnosis: "sore leg", treatmentLog: [{ performedBy: "x", note: "Full exam" }] }] });
  const closers = [() => temp.close()];
  t.after(async () => { for (const close of closers.reverse()) await close(); });
  const north = { type: "staff", id: "admin-1", clinicId: "north", role: "admin" };
  await temp.store.upsertVisit({ id: "v-1", reasonForVisit: "limping" }, { source: "ui", actor: { type: "staff", id: "desk-1", clinicId: "north", role: "staff" } }); // binds the store to north
  await temp.store.setAgentState("visit-summary", "on", { actor: north, reason: "testing" });
  const service = { type: "system", id: "agent", clinicId: "north", role: "service" };
  const state = createDurableState({ authority: temp.store.authority });
  const workflow = createWorkflowAudit({ dataStore: temp.store, executor: service });
  const approvals = createApprovalGate({ store: temp.store, state, workflow, executor: service });
  closers.push(() => approvals.cancelAll());
  const seen = { calls: 0, diagnostics: [] };
  const jobs = createAgentJobs({ store: temp.store, state, approvals, workflow, roster: { list: async () => [] }, clinicId: workerClinic, env: {},
    registry: handoffRegistry(t), diagnostics: (line) => seen.diagnostics.push(line), runModel: async () => { seen.calls++; return JSON.stringify(SUMMARY); } });
  await jobs.request({ agentId: "visit-summary", visitId: "v-1", actor: north });
  assert.equal(await jobs.runOnce(), true);
  const [row] = await state.list("agent_jobs", { owner: "open" });
  return { ...seen, messages: await temp.store.listAgentMessages(), status: (await jobs.list("v-1"))[0].status, owed: row?.data.owedAudit ?? null,
    succeeded: (await temp.store.listAuditEvents({ action: "agent.job" })).filter((e) => e.outcome === "success").length };
}

test("56 e2e #255: through the job worker, a clinic-bound run with another clinic's identity fails closed; the same run with its own clinic drafts", { timeout: 60000 }, async (t) => {
  const foreign = await boundWorker(t, "south");
  assert.equal(foreign.calls, 0, "nothing reached a model");
  assert.equal(foreign.messages.length, 0, "no hop was logged under the foreign identity");
  // #57 (AC4, fail closed) with #56: the attempt's own audit cannot be written under the foreign identity either, so
  // the job is handed back still running, owing that audit, instead of moving on to a retry without evidence.
  assert.equal(foreign.status, "running", "the attempt failed and the job is held back until its audit is durable");
  assert.deepEqual([foreign.owed?.attempt, foreign.owed?.outcome, foreign.owed?.next], [1, "failure", "retry"]);
  assert.equal(foreign.succeeded, 0);
  assert.match(foreign.diagnostics.join("\n"), /attempt 1 failed/);
  // Control: identical setup, only the worker's clinic identity differs.
  const own = await boundWorker(t, "north");
  assert.deepEqual([own.calls, own.status], [1, "drafted"]);
  assert.ok(own.messages.length > 0 && own.messages.every((m) => m.initiator.clinicId === "north" && m.depth === 1));
});
