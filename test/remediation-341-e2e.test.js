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
import { assertPublished, barrier, blockedAt, expireClaim, publication } from "./helpers/remediation341.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

test("end-to-end (AC1–AC3, AC6, AC7): staff see one draft and one visit result after the stale worker resumes", { timeout: 20000 }, async (t) => {
  const { first, second } = await twoProcesses(t, sqliteFactory);
  const clinicId = "north";
  await first.bindClinic(clinicId);
  const staff = { ...ADMIN, clinicId };
  const executor = { ...EXEC, clinicId };
  const patient = await first.upsertPatient(PATIENT, { source: "ui", actor: staff });
  const visit = await first.upsertVisit({ ...VISIT, patientId: patient.id }, { source: "ui", actor: staff });
  const pause = barrier();
  const calls = [];
  const runModel = (worker) => async ({ agentId }) => {
    calls.push(worker);
    return JSON.stringify(ANSWERS[agentId]);
  };
  const roster = { list: async () => [], listSync: () => [] };
  const make = (store, worker) => {
    const state = createDurableState({ authority: store.authority });
    const workflow = createWorkflowAudit({ dataStore: store, executor });
    const propose = workflow.proposal;
    workflow.proposal = async (input) => {
      if (worker === "A" && input.jobPublication) await pause.pause();
      return propose(input);
    };
    const gate = createApprovalGate({ store, state, workflow, executor, diagnostics: () => {} });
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
  const [{ id }] = (await B.state.list(JOBS_TABLE)).filter(({ data }) => data.agentId === "visit-summary");

  const running = A.jobs.runOnce();
  running.catch(() => {});
  try {
    await blockedAt(pause, running);
    await expireClaim(B.state, id);
    assert.equal(await B.jobs.runOnce(), true);
    const beforeQueue = await queue();
    assert.equal(beforeQueue.length, 1);
    const beforeRuns = await send("GET", runsPath);
    assert.equal(beforeRuns.status, 200);
    assert.deepEqual(beforeRuns.body.filter((run) => run.agentId === "visit-summary").map((run) => [run.id, run.status, run.attempts]), [[id, "drafted", 2]]);
    pause.release();
    assert.equal(await running, true);

    assert.deepEqual(await queue(), beforeQueue, "staff must not see a second draft from the released worker");
    assert.deepEqual(await send("GET", runsPath), beforeRuns);
    const snapshot = await publication(second, B.state, id);
    // The authenticated close itself has a chat proposal and terminal, apart from the agent drafts.
    snapshot.created = snapshot.created.filter((e) => e.metadata.source === "workflow");
    snapshot.terminals = snapshot.terminals.filter((e) => e.metadata.source === "workflow");
    const winner = assertPublished(snapshot, { jobId: id, runId: snapshot.job.runId, attempts: [[1, "failure", "lease_expired"], [2, "success", null]] });
    assert.equal(beforeQueue[0].id, winner);

    const rerun = await send("POST", runsPath, { agentId: "visit-summary" });
    assert.equal(rerun.status, 202);
    assert.equal(await B.jobs.runOnce(), true);
    const [replacement, extra] = await queue();
    assert.equal(extra, undefined);
    assert.equal(replacement.event, "staff.requested");
    assert.notEqual(replacement.id, winner);
    assert.equal((await B.state.get(JOBS_TABLE, rerun.body.id)).data.proposalId, replacement.id);
    assert.deepEqual(calls, ["A", "B", "B"]);
    t.diagnostic(`authenticated close published ${winner}; authorized Re-run published ${replacement.id}`);
  } finally {
    pause.release();
    await running.catch(() => {});
    await A.gate.releaseLocal();
    await B.gate.releaseLocal();
  }
});
