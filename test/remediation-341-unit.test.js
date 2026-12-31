import assert from "node:assert/strict";
import test from "node:test";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createDurableState } from "../lib/durableState.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { createStore } from "../lib/store.js";
import { EXEC } from "./helpers/ma15.js";
import { APPROVALS, barrier } from "./helpers/remediation341.js";

for (const condition of ["taken over", "expired", "wrong run", "wrong visit", "wrong trigger", "current"]) {
  test(`unit (AC1–AC4): ${condition} at the atomic publication boundary`, { timeout: 5000 }, async () => {
    let clock = 100;
    const now = () => clock;
    const session = "agent:visit-summary:visit-1";
    const scope = { id: "job-1", agentId: "visit-summary", visitId: "visit-1", event: "visit.closed", now };
    const row = { id: scope.id, owner: "open", expiresAt: 1000, data: {
      status: "running", visitId: scope.visitId, agentId: scope.agentId, event: scope.event, runId: "run-a", claim: "claim-a", leaseUntil: 110,
    } };
    const proposals = new Map();
    const writes = [];
    const tx = {
      now, getMeta: () => null,
      getState: (table, id) => table === JOBS_TABLE && id === row.id ? structuredClone(row) : proposals.get(id),
      listState: () => [],
      putState: (table, value) => { assert.equal(table, APPROVALS); proposals.set(value.id, value); },
      updateState: (table, id, data) => { assert.equal(table, APPROVALS); proposals.get(id).data = data; return true; },
      findEventByRequest: () => null,
      insertEvent(event) { writes.push(event.target.id); return event; },
    };
    const authority = { read: (work) => work(tx), write: (work) => work(tx), ready() {}, close() {}, probeWrite() {}, acquireLock() {} };
    const state = createDurableState({ authority, now });
    const callbacks = [];
    const store = { ...createStore({ authority, patientsPath: "unused.json" }), async findVersion() { return { record: { id: "visit-1" } }; } };
    const A = createApprovalGate({ store, executor: EXEC, state, now, diagnostics: () => {} });
    const B = createApprovalGate({ store, executor: EXEC, state, now, diagnostics: () => {} });
    const pause = barrier();
    const propose = (gate, claim, runId) => {
      const recorded = Promise.withResolvers();
      const outcome = gate.propose(session, "upsert_visit", { id: "visit-1", visitSummary: { reason: "limping" } }, "workflow", EXEC, {
        run: { runId, executor: EXEC, initiator: EXEC, source: "workflow" }, agent: scope.agentId,
        trigger: { jobId: scope.id, event: scope.event }, jobPublication: { ...scope, claim, runId },
        onRecorded({ id }) { callbacks.push(id); recorded.resolve(id); },
      });
      return Promise.race([recorded.promise, outcome]);
    };

    const a = (async () => { await pause.pause(); return propose(A, "claim-a", "run-a"); })();
    const aOutcome = a.catch((error) => error.code);
    try {
      await pause.entered;
      if (condition === "taken over") {
        Object.assign(row.data, { claim: "claim-b", runId: "run-b", leaseUntil: 120 });
        assert.equal(await propose(B, "claim-b", "run-b"), "draft.run-b");
      } else if (condition === "expired") clock = row.data.leaseUntil;
      else if (condition === "wrong run") row.data.runId = "other-run";
      else if (condition === "wrong visit") row.data.visitId = "other-visit";
      else if (condition === "wrong trigger") row.data.event = "staff.requested";
      pause.release();
      await aOutcome;
      const expected = condition === "current" ? ["draft.run-a"] : condition === "taken over" ? ["draft.run-b"] : [];
      assert.deepEqual([...proposals.keys()], expected, "only the matching live claim can persist a draft");
      assert.deepEqual(writes, expected);
      assert.deepEqual(callbacks, expected);
      assert.equal(await aOutcome, condition === "current" ? "draft.run-a" : "LEASE_FENCED");
    } finally {
      pause.release();
      await aOutcome;
      await A.releaseLocal();
      await B.releaseLocal();
    }
  });
}
