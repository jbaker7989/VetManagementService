import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../server.js";
import { createAgentJobs } from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { createWorkflowAudit } from "../lib/workflowAudit.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { twoProcesses } from "./helpers/durableAdapters.js";
import { ADMIN, ANSWERS, EXEC, PATIENT, VISIT } from "./helpers/ma15.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { barrier, blockedAt, expireClaim } from "./helpers/remediation341.js";
import { faultPublication } from "./helpers/remediation344.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

test("end-to-end (AC1, AC3, AC6, AC7): staff keep a reviewable draft during a failed replacement and can decide it during retry", { timeout: 20000 }, async (t) => {
  const { first, second } = await twoProcesses(t, sqliteFactory);
  const clinicId = "north";
  await first.bindClinic(clinicId);
  const staff = { ...ADMIN, clinicId };
  const executor = { ...EXEC, clinicId };
  const patient = await first.upsertPatient(PATIENT, { source: "ui", actor: staff });
  const visit = await first.upsertVisit({ ...VISIT, patientId: patient.id }, { source: "ui", actor: staff });
  const fault = barrier();
  const retry = barrier();
  const calls = [];
  const runModel = (worker) => async ({ agentId }) => {
    calls.push(worker);
    return JSON.stringify(ANSWERS[agentId]);
  };
  const roster = { list: async () => [], listSync: () => [] };
  const make = (store, worker) => {
    const state = createDurableState({ authority: store.authority });
    const workflow = createWorkflowAudit({ dataStore: store, executor });
    const gate = createApprovalGate({ store, state, workflow, executor, diagnostics: () => {} });
    const propose = gate.propose;
    gate.propose = async (...args) => {
      if (args[5]?.jobPublication?.event === "staff.requested") await (worker === "A" ? fault : retry).pause();
      return propose(...args);
    };
    const jobs = createAgentJobs({ evaluation: evidenceGate(store), store, state, workflow, approvals: gate, clinicId, roster, env: {}, runModel: runModel(worker) });
    return { state, workflow, gate, jobs };
  };
  const A = make(first, "A");
  const B = make(second, "B");
  const provider = await startOidcProvider({ subject: "oidc|admin-1" });
  t.after(() => provider.close());
  const app = await serve(createApp({
    specialistGate: evidenceGate(second), dataStore: second, state: B.state, approvals: B.gate, workflow: B.workflow, agentJobs: B.jobs, veterinarians: roster,
    env: clinicEnv({ issuer: provider.issuer }), allowLoopbackOIDCForTests: true,
  }));
  t.after(() => app.close());
  const headers = { ...await signIn(app.base, provider), "Content-Type": "application/json" };
  const send = async (method, route, body) => {
    const r = await call(app.base, route, { method, headers, body });
    return { status: r.status, body: r.body ? JSON.parse(r.body) : null };
  };
  const { body: { sessionId } } = await send("POST", "/api/session", {});
  const actions = async () => (await send("GET", `/api/actions?sessionId=${sessionId}`)).body;
  const queue = async () => (await actions()).filter((action) => action.source === "agent");
  const runsPath = `/api/visits/${visit.id}/agent-runs`;
  assert.equal((await send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);

  const queued = Promise.withResolvers();
  const closing = B.gate.propose(sessionId, "upsert_visit", { id: visit.id, status: "closed" }, "chat", staff,
    { onRecorded: queued.resolve });
  const { id: closeId } = await queued.promise;
  await B.gate.whenRecorded(closeId);
  assert.equal((await send("POST", `/api/actions/${closeId}/approve`, { sessionId })).status, 200);
  assert.equal((await closing).approved, true);
  assert.equal(await A.jobs.runOnce(), true);
  const [prior] = await queue();
  assert.ok(prior);

  const { first: otherClinic } = await twoProcesses(t, sqliteFactory);
  await otherClinic.bindClinic("south");
  const otherState = createDurableState({ authority: otherClinic.authority });
  const otherGate = createApprovalGate({ store: otherClinic, state: otherState });
  const otherApp = await serve(createApp({ specialistGate: evidenceGate(otherClinic), dataStore: otherClinic, state: otherState, approvals: otherGate, veterinarians: roster,
    env: clinicEnv({ clinicId: "south", issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => otherApp.close());
  const otherHeaders = { ...await signIn(otherApp.base, provider), "Content-Type": "application/json" };
  const otherSession = JSON.parse((await call(otherApp.base, "/api/session", { method: "POST", headers: otherHeaders, body: {} })).body).sessionId;
  const foreignDecision = await call(otherApp.base, `/api/actions/${prior.id}/reject`, {
    method: "POST", headers: otherHeaders, body: { sessionId: otherSession },
  });
  assert.equal(foreignDecision.status, 404, "a signed-in staff member from another clinic cannot decide the draft");

  const rerun = await send("POST", runsPath, { agentId: "visit-summary" });
  assert.equal(rerun.status, 202);
  const restore = faultPublication(first.authority, (point) => {
    if (point === "before insert") throw new Error("synthetic replacement insert failure");
  });
  const failed = A.jobs.runOnce();
  failed.catch(() => {});
  let running;
  try {
    await blockedAt(fault, failed);
    assert.deepEqual(await queue(), [prior], "staff can still review the original while replacement is writing");
    fault.release();
    await assert.rejects(failed, { code: "DRAFT_RECORDING_PENDING" });
    assert.deepEqual(await queue(), [prior], "staff can still review the original after rollback");
    const pending = await send("GET", runsPath);
    assert.equal(pending.status, 200);
    assert.equal(pending.body.find(({ id }) => id === rerun.body.id).status, "running");

    await expireClaim(B.state, rerun.body.id);
    running = B.jobs.runOnce();
    await blockedAt(retry, running);
    assert.equal((await send("POST", `/api/actions/${prior.id}/reject`, { sessionId })).status, 200);
    retry.release();
    assert.equal(await running, true);
    const [replacement, extra] = await queue();
    assert.equal(extra, undefined);
    assert.equal(replacement.event, "staff.requested");
    assert.notEqual(replacement.id, prior.id);
    const finished = await send("GET", runsPath);
    assert.equal(finished.body.find(({ id }) => id === rerun.body.id).status, "drafted");
    assert.equal((await B.state.get(JOBS_TABLE, rerun.body.id)).data.proposalId, replacement.id);
    const audit = await second.listAuditEvents({ requestId: prior.id });
    assert.deepEqual(audit.map((event) => event.action), ["workflow.proposal", "workflow.proposal_terminal"]);
    assert.equal(audit[1].metadata.terminal, "rejected", "the earlier staff decision wins the race");
    assert.deepEqual(calls, ["A", "A", "B"]);
  } finally {
    fault.release();
    retry.release();
    await Promise.allSettled([failed, running]);
    restore();
    await A.gate.releaseLocal();
    await B.gate.releaseLocal();
  }
});
