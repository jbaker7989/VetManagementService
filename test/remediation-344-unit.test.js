import assert from "node:assert/strict";
import test from "node:test";
import { createApprovalGate } from "../lib/approvalGate.js";
import { JOBS_TABLE } from "../lib/agents/jobRecords.js";
import { createStore } from "../lib/store.js";
import { createDurableState } from "../lib/durableState.js";
import { EXEC } from "./helpers/ma15.js";
import { APPROVALS } from "./helpers/remediation341.js";
import { faultPublication } from "./helpers/remediation344.js";

for (const failure of ["before insert", "after insert", "after event", "after terminal", null]) {
  test(`unit (AC1, AC3, AC4): ${failure ?? "successful publication"} orders state, audit and callbacks`, async () => {
    const now = () => 100;
    const sessionId = "agent:visit-summary:visit-1";
    const publication = { id: "job-2", agentId: "visit-summary", visitId: "visit-1", event: "staff.requested", claim: "claim-2", runId: "run-2", now };
    const body = (runId, jobId, event) => ({
      tool: "upsert_visit", params: { id: "visit-1" }, diff: { changes: [] }, source: "workflow", executor: EXEC,
      run: { runId, executor: EXEC, initiator: EXEC, source: "workflow" }, agent: publication.agentId, trigger: { jobId, event },
    });
    const prior = { id: "draft.run-1", owner: sessionId, seq: 1, expiresAt: 500, data: body("run-1", "job-1", "visit.closed") };
    const job = { id: publication.id, owner: "open", data: { ...publication, now: undefined, status: "running", leaseUntil: 200 } };
    let committed = { rows: new Map([[prior.id, prior]]), events: new Map() };
    const handle = ({ rows, events }) => ({
      now, getMeta: () => null,
      getState: (table, id) => table === JOBS_TABLE ? job : rows.get(id),
      listState: (table, { afterSeq = 0 }) => [...rows.values()].filter(({ seq }) => seq > afterSeq),
      countState: () => rows.size,
      putState: (table, row) => rows.set(row.id, { ...row, seq: 2 }),
      updateState(table, id, data) { const row = rows.get(id); if (!row) return false; row.data = data; return true; },
      takeState(table, id) { const row = rows.get(id); rows.delete(id); return row; },
      findEventByRequest: (id, action) => events.get(`${id}:${action}`),
      insertEvent(event, fingerprint) { events.set(`${event.requestId}:${event.action}`, { event, fingerprint }); return event; },
    });
    const authority = {
      clockSource: "host", ready() {}, probeWrite() {}, acquireLock() {}, close() {},
      read: (work) => work(handle(committed)),
      async write(work) {
        const staged = structuredClone(committed);
        const result = await work(handle(staged));
        committed = staged;
        return result;
      },
    };
    let applied;
    const store = { ...createStore({ authority, patientsPath: "unused.json" }),
      async findVersion() { return { record: { id: "visit-1" } }; },
      async upsertVisit(params) { applied = params; return params; },
    };
    const state = createDurableState({ authority, now });
    const gate = createApprovalGate({ store, state, now, executor: EXEC, diagnostics: () => {}, maxPending: 1 });
    const observed = [];
    const restore = faultPublication(authority, (point) => {
      observed.push(point);
      if (point === failure) throw new Error(point);
    });
    const propose = (reason, recorded) => gate.propose(sessionId, "upsert_visit", { id: "visit-1", visitSummary: { reason } }, "workflow", EXEC, {
      ...body(publication.runId, publication.id, publication.event), jobPublication: publication,
      onRecorded: ({ id }) => { observed.push("recorded"); recorded.resolve(id); },
    });
    try {
      const recorded = Promise.withResolvers();
      const action = propose("limping", recorded);
      const outcome = await Promise.race([action, recorded.promise]).catch((error) => error.code);
      if (failure) {
        assert.equal(outcome, "DRAFT_RECORDING_PENDING");
        assert.deepEqual([...committed.rows.keys()], [prior.id]);
        assert.equal(committed.events.size, 0);
        assert.equal(gate.isLocal("draft.run-2"), false);
        assert.equal(observed.at(-1), failure);
      } else {
        assert.equal(outcome, "draft.run-2", "replacement can take the prior draft's slot");
        assert.deepEqual([...committed.rows.keys()], [outcome]);
        assert.deepEqual([...committed.events.values()].map(({ event }) => [event.target.id, event.action]),
          [[outcome, "workflow.proposal"], [prior.id, "workflow.proposal"], [prior.id, "workflow.proposal_terminal"]]);
        assert.equal(committed.rows.get(outcome).data.proposalEventId, committed.events.get(`${outcome}:workflow.proposal`).event.eventId);
        assert.deepEqual(observed, ["before insert", "after insert", "after event", "after event", "after terminal", "after commit", "recorded"]);

        const replay = Promise.withResolvers();
        const replayed = propose("sore paw", replay);
        assert.equal(await Promise.race([replayed, replay.promise]), outcome);
        assert.equal(committed.events.size, 3, "a replay reuses the original events");
        const reviewer = { type: "staff", id: "vet-1", clinicId: null, role: "veterinarian" };
        assert.equal(await gate.approve(sessionId, outcome, reviewer), true);
        assert.equal(applied.visitSummary.reason, "limping", "a replay cannot replace the recorded content in local review");
        assert.equal((await action).approved, true);
      }
    } finally {
      restore();
      await gate.releaseLocal();
    }
  });
}
