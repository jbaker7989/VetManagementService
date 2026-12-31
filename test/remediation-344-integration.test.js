import assert from "node:assert/strict";
import test from "node:test";
import { JOBS_TABLE, draftSessionOf } from "../lib/agents/jobRecords.js";
import { ADAPTERS, DESK } from "./helpers/durableAdapters.js";
import { ADMIN, EXEC, clinicOver, processOver } from "./helpers/ma15.js";
import { APPROVALS, barrier, blockedAt, expireClaim } from "./helpers/remediation341.js";
import { faultPublication } from "./helpers/remediation344.js";

const summaries = async (store, action) => (await store.listAuditEvents({ action })).map((e) => [e.target.id, e.runId, e.causationId, e.eventId]);
const created = (store) => summaries(store, "workflow.proposal");
const terminals = (store) => summaries(store, "workflow.proposal_terminal");
const ids = async (f, worker = f.a) => (await f.drafts(worker.gate)).map(({ id }) => id);

for (const [name, factory, skip] of ADAPTERS) {
  for (const failure of ["before insert", "after insert", "after event", "after terminal", "after commit"]) {
    test(`integration (${name}, AC1–AC3, AC5, AC7): replacement fault ${failure}`, { skip, timeout: 60000 }, async (t) => {
      const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
      const B = processOver(f.second, { runModel: f.runModel });
      t.after(() => Promise.all([f.a.gate.releaseLocal(), B.gate.releaseLocal()]));
      await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
      assert.equal(await f.a.jobs.runOnce(), true);
      const [old] = await created(f.second);
      const rerun = await B.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: ADMIN });
      const restore = faultPublication(f.first.authority, (point) => {
        if (point === failure) throw new Error(`synthetic ${point} fault`);
      });
      try {
        await assert.rejects(f.a.jobs.runOnce(), { code: "DRAFT_RECORDING_PENDING" });
      } finally {
        restore();
      }

      const beforeRecovery = await B.state.get(JOBS_TABLE, rerun.id);
      const lostAck = failure === "after commit";
      const failedRun = beforeRecovery.data.runId;
      assert.deepEqual(await ids(f, B), [lostAck ? `draft.${failedRun}` : old[0]], "a rollback preserves the prior reviewable draft");
      assert.equal((await created(f.second)).length, lostAck ? 2 : 1, "creation evidence shares replacement's commit");
      assert.deepEqual((await terminals(f.second)).map(([id]) => id), lostAck ? [old[0]] : []);
      assert.equal(beforeRecovery.data.status, "running");

      await expireClaim(B.state, rerun.id);
      assert.equal(await B.jobs.runOnce(), true);
      const { data: finished } = await B.state.get(JOBS_TABLE, rerun.id);
      const allCreated = await created(f.second);
      assert.deepEqual(allCreated.map(([id, run]) => [id, run]), [[old[0], old[1]], [finished.proposalId, finished.runId]]);
      assert.deepEqual((await terminals(f.second)).map(([id, run, cause]) => [id, run, cause]), [[old[0], old[1], old[3]]]);
      assert.deepEqual(await ids(f, B), [finished.proposalId]);
      const [row] = await B.state.list(APPROVALS, { anyAge: true });
      assert.deepEqual([row.id, row.data.proposalEventId, row.data.trigger.jobId], [finished.proposalId, allCreated[1][3], rerun.id]);
      assert.equal(finished.status, "drafted");
      assert.equal(finished.owedAudit, null);
      assert.equal(finished.runId === failedRun, lostAck);
      assert.equal(f.calls.length, lostAck ? 2 : 3);
      assert.deepEqual((await f.jobAudits()).map(([outcome, , attempt, reason]) => [outcome, attempt, reason]),
        [["success", 1, null], ["failure", 1, "lease_expired"], ["success", 2, null]]);
      assert.equal(await B.jobs.runOnce(), false);
    });
  }

  for (const terminal of ["cancelled", "expired"]) {
    test(`integration (${name}, AC2, AC5, AC7): original job adopts an insert-only legacy draft after it is ${terminal}`, { skip, timeout: 60000 }, async (t) => {
      const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
      const A = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (workflow) => ({ ...workflow,
        async proposal(input) {
          const original = await f.row("visit-summary");
          const owner = draftSessionOf(original.data);
          if (!await f.a.state.get(APPROVALS, input.proposalId)) {
            await f.a.state.put(APPROVALS, { id: input.proposalId, owner, expiresAt: Date.now() + 60000, data: {
              tool: input.tool, params: { id: f.visitId }, diff: { changes: input.fields.map((field) => ({ field })) },
              source: "workflow", executor: EXEC, initiator: input.run.initiator, run: input.run,
              agent: original.data.agentId, trigger: { jobId: original.id, event: original.data.event },
            } });
          }
          throw new Error("legacy stop after insert");
        },
      }) });
      const B = processOver(f.second, { runModel: f.runModel });
      t.after(() => Promise.all([A.gate.releaseLocal(), B.gate.releaseLocal()]));
      const close = (status) => f.first.upsertVisit({ id: f.visitId, status }, { source: "ui", actor: DESK });
      await close("closed");
      await assert.rejects(A.jobs.runOnce(), { code: "DRAFT_RECORDING_PENDING" });
      const original = await f.row("visit-summary");
      const [legacy] = await B.state.list(APPROVALS, { anyAge: true });
      assert.equal(legacy.data.proposalEventId, undefined);
      assert.equal(legacy.data.run.runId, original.data.runId);
      assert.deepEqual(await created(f.second), []);
      const [expiry] = terminal === "expired" ? await B.state.claimExpired(APPROVALS, { id: legacy.id, anyAge: true, leaseMs: 60000 }) : [];
      await close("in-treatment");
      await close("closed");
      await B.jobs.runOnce();
      const newer = (await f.rows()).find(({ id, data }) => id !== original.id && data.agentId === original.data.agentId);
      assert.equal(newer.data.status, "drafted");
      assert.deepEqual(await ids(f, B), [newer.data.proposalId]);
      if (expiry) {
        assert.deepEqual(await terminals(f.second), [], "replacement leaves the earlier expiry claim intact");
        await B.state.releaseExpired(APPROVALS, legacy.id, expiry.data.expiryClaim.token);
        await B.gate.sweepExpired();
      }
      await expireClaim(B.state, original.id);
      await B.jobs.runOnce();
      assert.deepEqual(f.calls, ["visit-summary", "visit-summary"], "the earlier job adopts its durable result after supersession");
      const adopted = (await B.state.get(JOBS_TABLE, original.id)).data;
      assert.deepEqual([adopted.status, adopted.proposalId, adopted.runId, adopted.owedAudit], ["drafted", legacy.id, original.data.runId, null]);
      const creation = await created(f.second);
      assert.deepEqual(creation.map(([id]) => id).sort(), [legacy.id, newer.data.proposalId].sort());
      assert.deepEqual((await terminals(f.second)).map(([id, run, cause]) => [id, run, cause]),
        [[legacy.id, adopted.runId, creation.find(([id]) => id === legacy.id)[3]]]);
      assert.equal((await f.second.listAuditEvents({ requestId: legacy.id, action: "workflow.proposal_terminal" }))[0].metadata.terminal, terminal);
      assert.deepEqual(await ids(f, B), [newer.data.proposalId]);
    });
  }

  test(`integration (${name}, AC1, AC3, AC5, AC7): a stale replacement cannot retire the winning draft`, { skip, timeout: 60000 }, async (t) => {
    const f = await clinicOver(t, factory, { enable: ["visit-summary"] });
    const B = processOver(f.second, { runModel: f.runModel });
    const pause = barrier();
    const stale = processOver(f.first, { runModel: f.runModel, wrapWorkflow: (workflow) => ({ ...workflow,
      async proposal(input) { await pause.pause(); return workflow.proposal(input); },
    }) });
    t.after(() => Promise.all([f.a.gate.releaseLocal(), B.gate.releaseLocal(), stale.gate.releaseLocal()]));
    await f.first.upsertVisit({ id: f.visitId, status: "closed" }, { source: "ui", actor: DESK });
    await f.a.jobs.runOnce();
    const prior = await ids(f, B);
    const rerun = await B.jobs.request({ agentId: "visit-summary", visitId: f.visitId, actor: ADMIN });
    const running = stale.jobs.runOnce();
    try {
      await blockedAt(pause, running);
      assert.deepEqual(await ids(f, B), prior);
      await expireClaim(B.state, rerun.id);
      assert.equal(await B.jobs.runOnce(), true);
      const winner = await ids(f, B);
      assert.equal(winner.length, 1);
      assert.notDeepEqual(winner, prior);
      pause.release();
      await running;
      assert.deepEqual(await ids(f, B), winner);
      assert.deepEqual((await B.state.get(JOBS_TABLE, rerun.id)).data.proposalId, winner[0]);
      assert.deepEqual((await created(f.second)).map(([id]) => id), [...prior, ...winner]);
      assert.deepEqual((await terminals(f.second)).map(([id]) => id), prior);
    } finally {
      pause.release();
      await running;
    }
  });
}
