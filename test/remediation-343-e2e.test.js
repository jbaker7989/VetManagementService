import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../server.js";
import { attemptRequestId, startAgentWorker } from "../lib/agents/jobs.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";
import { CLINIC, PG_SKIP } from "./helpers/hopRollout.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { AGENT, admin, withRollout } from "./helpers/remediation343.js";
import { evidenceGate } from "./helpers/specialistEvidence.js";

async function runWorkerPass(jobs) {
  const worked = Promise.withResolvers();
  const worker = startAgentWorker({
    async runOnce() {
      try {
        const result = await jobs.runOnce();
        worked.resolve(result);
        return result;
      } catch (error) {
        worked.reject(error);
        throw error;
      }
    },
  }, { intervalMs: 10 });
  try {
    return await worked.promise;
  } finally {
    await worker.stop();
  }
}

test("#343 PostgreSQL E2E AC2/AC4/AC5: authenticated switches preserve eligible work through the legacy drain", { skip: PG_SKIP, timeout: 90000 }, async (t) => {
  await withRollout(t, async (f) => {
    const { store, state, workflow, gate, jobs, roster } = f.current;
    const member = { sub: `oidc|${admin.id}`, id: admin.id, role: admin.role };
    const provider = await startOidcProvider({ subject: member.sub });
    let app;
    try {
      app = await serve(createApp({
        specialistGate: evidenceGate(store), dataStore: store, state, workflow, approvals: gate, agentJobs: jobs, veterinarians: roster,
        env: clinicEnv({ clinicId: CLINIC, issuer: provider.issuer, members: [member] }), allowLoopbackOIDCForTests: true,
      }));
      const headers = { ...await signIn(app.base, provider), "Content-Type": "application/json" };
      const send = async (method, route, body, status = 200) => {
        const response = await call(app.base, route, { method, headers, body });
        assert.equal(response.status, status, `${method} ${route}`);
        return JSON.parse(response.body);
      };
      const change = (state, status) => send("PUT", `/api/agents/${AGENT}`, { state, reason: "testing" }, status);
      const runs = async (id) => (await send("GET", `/api/visits/${id}/agent-runs`)).filter((row) => row.agentId === AGENT);
      const { sessionId } = await send("POST", "/api/session", {});
      const queue = async () => (await send("GET", `/api/actions?sessionId=${sessionId}`)).filter((action) => action.source === "agent");

      assert.equal((await send("GET", "/api/agents")).pauseAvailable, false);
      await change("on");
      const cancelled = await f.newVisit();
      await f.closeVisit(cancelled.id);
      await change("off");
      assert.deepEqual((await runs(cancelled.id)).map(({ status, reason }) => [status, reason]), [["skipped", "agent_off"]]);
      assert.equal((await change("paused", 409)).code, "AGENT_PAUSE_ROLLOUT_PENDING");
      await f.activateAfterDrain();
      assert.equal((await send("GET", "/api/agents")).pauseAvailable, true);
      assert.equal((await change("paused")).state, "paused");

      const visit = await f.newVisit();
      const recorded = Promise.withResolvers();
      const decision = gate.propose(sessionId, "upsert_visit", { id: visit.id, status: "closed" }, "chat", admin, { onRecorded: recorded.resolve });
      const { id: approvalId } = await recorded.promise;
      await gate.whenRecorded(approvalId);
      await send("POST", `/api/actions/${approvalId}/approve`, { sessionId });
      assert.equal((await decision).approved, true);
      const [held] = await runs(visit.id);
      assert.deepEqual([held.status, held.attempts], ["held", 0]);
      await assert.rejects(f.legacy.ask("runJob", CLINIC), { code: "STORAGE_WRITE_FAILED" });

      const pausedWorker = f.startCurrent();
      assert.equal(await runWorkerPass(pausedWorker.jobs), false);
      await pausedWorker.close();
      assert.deepEqual(await queue(), []);
      assert.equal((await change("on")).previousState, "paused");
      assert.equal((await change("on")).previousState, "on");

      const restarted = f.startCurrent();
      assert.equal(await runWorkerPass(restarted.jobs), true);
      const [finished] = await runs(visit.id);
      assert.deepEqual([finished.id, finished.status, finished.attempts], [held.id, "drafted", 1]);
      const drafts = await queue();
      assert.equal(drafts.length, 1);
      const persisted = await f.rowFor(visit.id);
      assert.deepEqual([drafts[0].id, drafts[0].agent], [persisted.data.proposalId, AGENT]);
      const creation = (await store.listAuditEvents({ action: "workflow.proposal" })).filter((e) => e.runId === persisted.data.runId);
      assert.deepEqual(creation.map((e) => e.target.id), [drafts[0].id]);
      const attempts = await store.listAuditEvents({ action: "agent.job" });
      assert.deepEqual(attempts.map((e) => [e.requestId, e.outcome, e.runId]), [[attemptRequestId(held.id, 1), "success", persisted.data.runId]]);
      assert.deepEqual(f.calls, [AGENT]);
      assert.deepEqual((await runs(cancelled.id)).map(({ status }) => status), ["skipped"]);
    } finally {
      await app?.close();
      await provider.close();
    }
  });
});
