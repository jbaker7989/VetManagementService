import assert from "node:assert/strict";
import test from "node:test";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { createStore } from "../lib/store.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { switchClinic, staff, until } from "./helpers/agentSwitches.js";
import { CAP, readBacklog, seedBacklog } from "./helpers/claimBacklog.js";

test("#340 E2E AC1/AC4/AC5: authenticated visit close drafts once beyond 10,001 older jobs", { timeout: 30_000 }, async (t) => {
  const at = Date.now() + 60_000;
  const f = await switchClinic(t, { http: true, now: () => at });
  const { "admin-1": admin, "desk-1": desk } = f.people;
  assert.equal((await admin.send("PUT", "/api/agents/visit-summary", { state: "on", reason: "testing" })).status, 200);
  const backlog = await seedBacklog(f.store.authority, CAP + 1);
  const queue = async () => {
    const reply = await desk.send("GET", `/api/actions?sessionId=${desk.sessionId}`);
    assert.equal(reply.status, 200);
    return reply.body;
  };
  const close = f.approvals.propose(desk.sessionId, "upsert_visit", { id: "v-1", status: "closed" }, "chat", staff("desk-1", "staff"));
  const action = await until(async () => (await queue()).find(({ tool }) => tool === "upsert_visit"));
  const decision = await desk.send("POST", `/api/actions/${action.id}/approve`, { sessionId: desk.sessionId });
  assert.equal(decision.status, 200);
  assert.equal((await close).approved, true);

  const processed = await f.jobs.runOnce();
  const runs = await desk.send("GET", "/api/visits/v-1/agent-runs");
  assert.equal(runs.status, 200);
  const run = runs.body.find(({ agentId }) => agentId === "visit-summary");
  const reader = createStore({ patientsPath: f.patientsPath, visitsPath: f.visitsPath });
  try {
    const saved = await reader.authority.read(async (tx) => (await tx.listState(JOBS_TABLE, { owner: "v-1" }))
      .find(({ data }) => data.agentId === "visit-summary"));
    const drafts = (await queue()).filter(({ source }) => source === "agent");
    const attempts = await reader.listAuditEvents({ action: "agent.job" });
    assert.deepEqual([processed, drafts.length, attempts.length], [true, 1, 1], "one worker pass must find the due job, draft and audit");
    assert.equal(await f.jobs.runOnce(), false, "the completed job cannot be claimed again");
    assert.deepEqual(f.calls, ["visit-summary"]);
    assert.deepEqual([run.status, run.attempts, run.id], ["drafted", 1, saved.id]);
    assert.deepEqual(drafts.map(({ id, agent, event }) => [id, agent, event]), [[saved.data.proposalId, "visit-summary", "visit.closed"]]);
    assert.deepEqual(attempts.map(({ outcome, metadata }) => [outcome, metadata.attempt]), [["success", 1]]);
    const proposals = await reader.listAuditEvents({ action: WORKFLOW_ACTIONS.proposal });
    assert.equal(proposals.filter(({ metadata }) => metadata.source === "workflow").length, 1);
    assert.deepEqual(await readBacklog(reader.authority), backlog);
    assert.equal(await f.state.clock(), at);
    t.diagnostic(`Drafted ${saved.id} once, with one attempt and ${backlog.length} unchanged rows`);
  } finally {
    await reader.close();
  }
});
