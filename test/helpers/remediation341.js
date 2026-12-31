import assert from "node:assert/strict";
import { JOBS_TABLE } from "../../lib/agents/jobRecords.js";

export const APPROVALS = "pending_approvals";

export function barrier() {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  return {
    entered: entered.promise,
    release: resume.resolve,
    async pause() { entered.resolve(); await resume.promise; },
  };
}

export async function blockedAt(gate, running) {
  await Promise.race([gate.entered, running.then(() => assert.fail("worker finished before reaching the barrier"))]);
}

export async function expireClaim(state, id) {
  const changed = await state.transition(JOBS_TABLE, id, (job, at) => {
    assert.equal(job.status, "running");
    return { data: { ...job, leaseUntil: at } };
  });
  assert.equal(changed, true);
}

export async function publication(store, state, jobId) {
  const { data: job } = await state.get(JOBS_TABLE, jobId);
  const rows = (await state.list(APPROVALS, { anyAge: true })).filter(({ data }) => data.trigger?.jobId === jobId);
  const created = await store.listAuditEvents({ action: "workflow.proposal" });
  const terminals = await store.listAuditEvents({ action: "workflow.proposal_terminal" });
  const attempts = (await store.listAuditEvents({ action: "agent.job" })).filter((event) => event.metadata.fromAgent === job.agentId);
  return { job, rows, created, terminals, attempts };
}

export function assertPublished(result, { jobId, runId, attempts }) {
  const { job, rows, created, terminals } = result;
  assert.equal(rows.length, 1, "one durable draft across the authority");
  const [row] = rows;
  assert.deepEqual([job.status, job.proposalId, job.runId, job.owedAudit], ["drafted", row.id, runId, null]);
  assert.deepEqual([row.data.trigger.jobId, row.data.run.runId], [jobId, runId]);
  assert.deepEqual(created.map((e) => [e.target.id, e.runId]), [[row.id, runId]]);
  assert.equal(row.data.proposalEventId, created[0].eventId);
  assert.deepEqual(terminals, [], "the winning draft was not cancelled");
  assert.deepEqual(result.attempts.map((e) => [e.metadata.attempt, e.outcome, e.metadata.reason ?? null]), attempts);
  assert.deepEqual(result.attempts.filter((e) => e.outcome === "success").map((e) => e.runId), [runId]);
  return row.id;
}
