import assert from "node:assert/strict";
import test from "node:test";
import { attemptRequestId, claimJob } from "../lib/agents/jobs.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { CLINIC, PG_SKIP } from "./helpers/hopRollout.js";
import { APPROVALS, expireClaim } from "./helpers/remediation341.js";
import { AGENT, admin, withRollout } from "./helpers/remediation343.js";
import { clampStatePages } from "./helpers/statePageClamp.js";

test("#343 PostgreSQL integration AC1/AC3: Pause cannot expose held work to the live legacy worker", { skip: PG_SKIP, timeout: 90000 }, async (t) => {
  await withRollout(t, async (f) => {
    await f.set("on");
    const visit = await f.newVisit();
    await f.closeVisit(visit.id);
    const before = await f.rowFor(visit.id);
    const auditBefore = await f.current.store.listAuditEvents({ action: "agent.switch" });
    const pause = await f.set("paused").then(() => "accepted", (error) => error.code ?? error.message);
    // Exercise the actual destructive path in the regression case, using the old worker and old store.
    const oldClaimed = pause === "accepted" ? await f.legacy.ask("runJob", CLINIC) : false;
    const after = await f.rowFor(visit.id);
    assert.deepEqual([pause, oldClaimed, after.data.status], ["AGENT_PAUSE_ROLLOUT_PENDING", false, "queued"]);
    assert.deepEqual(after, before);
    assert.deepEqual(await f.current.store.listAuditEvents({ action: "agent.switch" }), auditBefore);
  });
});

test("#343 PostgreSQL integration AC1–AC3/AC5: activation protects Pause, Off and one-time resume across worker versions", { skip: PG_SKIP, timeout: 90000 }, async (t) => {
  await withRollout(t, async (f) => {
    const { store, state } = f.current;
    const readActivation = (tx) => tx.agentHopWritesReady();
    const verify = async (visitId, id, expected) => {
      const row = await f.rowFor(visitId);
      assert.deepEqual([row.id, row.data.status, row.data.attempts], [id, expected, expected === "drafted" ? 1 : 0]);
      return row;
    };
    await f.set("on");
    const cancelled = await f.newVisit();
    await f.closeVisit(cancelled.id);
    const cancelledJob = await f.rowFor(cancelled.id);
    assert.equal((await f.set("off")).count, 1);
    assert.equal((await f.set("off")).count, 0);
    assert.equal(await f.legacy.ask("runJob", CLINIC), false);
    assert.equal((await verify(cancelled.id, cancelledJob.id, "skipped")).data.reason, "agent_off");

    await f.set("on");
    const blocker = await f.newVisit();
    await f.closeVisit(blocker.id);
    const { id: blockerId } = await f.rowFor(blocker.id);
    const held = await f.newVisit();
    await f.closeVisit(held.id);
    const { id: heldId } = await f.rowFor(held.id);
    const deadline = await state.clock() + 15 * 60_000;
    await state.transition(JOBS_TABLE, blockerId, (job) => ({ data: { ...job, nextAt: deadline } }));
    assert.equal(await store.authority.agentHopWritesReady(), false);
    assert.equal(await store.authority.read(readActivation), false);
    assert.equal(await store.authority.write(readActivation), false);
    assert.equal(await f.current.jobs.runOnce(), false, "the current worker waits for the #342 gate too");
    const bridge = await f.activateAfterDrain();
    assert.equal(await store.authority.agentHopWritesReady(), true);
    assert.equal(await store.authority.read(readActivation), true);
    assert.equal(await store.authority.write(readActivation), true);
    assert.equal((await f.set("paused")).count, 2);
    assert.equal((await f.set("paused")).count, 0);
    const heldRow = await verify(held.id, heldId, "held");
    await assert.rejects(f.set("on", { ...admin, clinicId: "south" }), { code: "AUDIT_CLINIC_MISMATCH" });
    assert.equal(await store.getAgentState(AGENT), "paused");
    await assert.rejects(f.legacy.ask("runJob", CLINIC), { code: "STORAGE_WRITE_FAILED" });
    const legacyRestart = await f.startLegacy();
    await assert.rejects(legacyRestart.ask("runJob", CLINIC), { code: "STORAGE_UNAVAILABLE" });
    assert.equal(await bridge.ask("runJob", CLINIC), false, "the pinned compatible worker leaves held work alone");
    assert.deepEqual(await f.rowFor(held.id), heldRow);
    const stoppingWorker = f.startCurrent();
    assert.equal(await stoppingWorker.jobs.runOnce(), false);
    await stoppingWorker.close();
    assert.deepEqual(f.calls, []);
    assert.deepEqual(await store.listAuditEvents({ action: "agent.job" }), []);

    assert.equal((await f.set("on")).count, 2);
    assert.equal((await f.set("on")).count, 0);
    const restarted = f.startCurrent();
    const pages = [];
    clampStatePages(restarted.store.authority, 1, { methods: ["write"], observe: (table, options, page) => {
      if (table === JOBS_TABLE && options.owner === "open") pages.push([options.afterSeq, options.limit, page.length]);
    } });
    assert.equal(await restarted.jobs.runOnce(), true);
    assert.deepEqual(pages.map(([, limit, length]) => [limit, length]), [[1000, 1], [1000, 1]]);
    assert.ok(pages[1][0] > pages[0][0], "the claim stops at the first due page");
    const finished = await verify(held.id, heldId, "drafted");
    assert.equal((await verify(blocker.id, blockerId, "queued")).data.nextAt, deadline);
    await verify(cancelled.id, cancelledJob.id, "skipped");
    assert.equal(await restarted.jobs.runOnce(), false);
    const proposals = await state.list(APPROVALS);
    assert.equal(proposals.length, 1);
    const [proposal] = proposals;
    const events = await store.listAuditEvents({ action: "workflow.proposal" });
    assert.deepEqual(events.map((e) => [e.target.id, e.runId]), [[finished.data.proposalId, finished.data.runId]]);
    assert.deepEqual([proposal.id, proposal.data.trigger.jobId, proposal.data.proposalEventId], [finished.data.proposalId, heldId, events[0].eventId]);
    const attempts = await store.listAuditEvents({ action: "agent.job" });
    assert.deepEqual(attempts.map((e) => [e.requestId, e.outcome, e.runId]), [[attemptRequestId(heldId, 1), "success", finished.data.runId]]);

    const abandoned = await f.newVisit();
    await f.closeVisit(abandoned.id);
    const { id: expiredId } = await f.rowFor(abandoned.id);
    const reserved = await state.claim(JOBS_TABLE, "open", (job, at) => job.visitId === abandoned.id ? claimJob(job, at, 60_000) : null);
    assert.equal(reserved.id, expiredId);
    assert.equal(await restarted.jobs.runOnce(), false, "a live reservation cannot be reclaimed");
    await expireClaim(state, expiredId);
    assert.equal(await restarted.jobs.runOnce(), true);
    assert.equal(await restarted.jobs.runOnce(), false);
    const recovered = await f.rowFor(abandoned.id);
    assert.deepEqual([recovered.id, recovered.data.status, recovered.data.attempts], [expiredId, "drafted", 2]);
    assert.deepEqual((await store.listAuditEvents({ action: "agent.job" })).map((e) => [e.requestId, e.outcome, e.metadata.reason]), [
      [attemptRequestId(heldId, 1), "success", undefined],
      [attemptRequestId(expiredId, 1), "failure", "lease_expired"],
      [attemptRequestId(expiredId, 2), "success", undefined],
    ]);
    assert.deepEqual(f.calls, [AGENT, AGENT]);
  });
});
