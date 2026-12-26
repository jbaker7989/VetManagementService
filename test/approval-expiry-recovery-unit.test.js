// #232 unit tests: an expired approval keeps a durable, fenced expiry claim until its terminal is recorded, so an
// audit failure leaves a retriable, operator-visible outcome instead of a lost terminal. In-memory durable state on an
// explicit clock, a stub store and a stub workflow recorder whose terminal append can fail. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { APPROVALS_TABLE, expiryHarness } from "./helpers/approvalExpiry.js";

const EXECUTOR = { type: "system", id: "agent", clinicId: null, role: "service" };
const LEASE_MS = 30_000;

// A terminal recorder with the audit boundary's (requestId, action) idempotency: the same terminal again returns the
// earlier event, a different one conflicts. fail() makes the next appends throw like an audit outage.
function recorder() {
  const events = [];
  let proposals = 0;
  let failing = false;
  const calls = { terminal: 0 };
  const store = {
    findPatient: async () => null,
    async listAuditEvents({ requestId } = {}) { return events.filter((event) => event.requestId === requestId); },
  };
  const workflow = {
    executor: EXECUTOR,
    async proposal({ proposalId }) {
      proposals++;
      const event = { eventId: `proposal-event-${proposals}`, action: "workflow.proposal", requestId: proposalId };
      events.push(event);
      return event;
    },
    async proposalTerminal({ proposalId, terminal, causationId, reason }) {
      calls.terminal++;
      if (failing) throw Object.assign(new Error("Audit storage unavailable"), { code: "AUDIT_UNAVAILABLE", status: 503 });
      const existing = events.find((event) => event.requestId === proposalId && event.action === "workflow.proposal_terminal");
      if (existing) {
        if (existing.metadata.terminal !== terminal) throw Object.assign(new Error("conflict"), { code: "REQUEST_CONFLICT", status: 409 });
        return existing;
      }
      const event = { eventId: `terminal-${proposalId}`, action: "workflow.proposal_terminal", requestId: proposalId, causationId, metadata: { terminal, reason } };
      events.push(event);
      return event;
    },
  };
  return {
    store, workflow, calls, events,
    fail() { failing = true; },
    restore() { failing = false; },
    terminals: (id) => events.filter((event) => event.requestId === id && event.action === "workflow.proposal_terminal"),
  };
}

function setup({ leaseMs = LEASE_MS } = {}) {
  const h = expiryHarness();
  const state = h.state();
  const audit = recorder();
  const diagnostics = [];
  const gate = h.gate(audit.store, state, { workflow: audit.workflow, diagnostics: (line) => diagnostics.push(line), expiryLeaseMs: leaseMs });
  return { h, state, audit, diagnostics, gate };
}

async function proposeRecorded(gate, name = "Synthetic Pup") {
  let id;
  const outcome = gate.propose("s1", "upsert_patient", { name, species: "dog" }, "chat", undefined, { onRecorded: (event) => { id = event.id; } });
  for (let i = 0; i < 50 && !id; i++) await new Promise((resolve) => setImmediate(resolve));
  await gate.whenRecorded(id);
  return { id, outcome };
}

const rowOf = async (state, id) => (await state.list(APPROVALS_TABLE, { anyAge: true })).find((row) => row.id === id) ?? null;

test("unit (AC1, AC2): a due proposal is finalized once, with the original proposal as causation", async () => {
  const { h, state, audit, gate } = setup();
  const { id } = await proposeRecorded(gate);
  await gate.releaseLocal();
  h.advance(h.ttlMs);
  const result = await gate.expireDue();
  assert.deepEqual(result, { finalized: 1, pendingRetry: 0, alreadyFinalized: 0, dropped: 0, outcomes: [{ id, outcome: "finalized" }] });
  assert.equal(await rowOf(state, id), null, "the durable row is removed only after its terminal");
  assert.deepEqual(audit.terminals(id).map((event) => [event.metadata.terminal, event.causationId]), [["expired", "proposal-event-1"]]);
  assert.deepEqual(await gate.expireDue(), { finalized: 0, pendingRetry: 0, alreadyFinalized: 0, dropped: 0, outcomes: [] });
  assert.equal(await gate.sweepExpired(), 0);
});

test("unit (AC1, AC2): a failed terminal append is a pending retry, stays durable, visible and ineligible, then finalizes once", async () => {
  const { h, state, audit, diagnostics, gate } = setup();
  const { id } = await proposeRecorded(gate);
  await gate.releaseLocal();
  h.advance(h.ttlMs);
  audit.fail();

  const failed = await gate.expireDue();
  assert.deepEqual(failed, { finalized: 0, pendingRetry: 1, alreadyFinalized: 0, dropped: 0, outcomes: [{ id, outcome: "pending_retry" }] });
  assert.deepEqual(audit.terminals(id), [], "nothing was recorded");
  const row = await rowOf(state, id);
  assert.ok(row, "the expiry decision is still durable");
  assert.equal(row.data.expiryClaim.attempts, 1);
  assert.equal(row.data.expiryClaim.failures, 1);
  assert.equal(row.data.expiryClaim.lastFailure, "audit_unavailable");
  assert.equal(row.data.expiryClaim.claimedAt, h.now());
  assert.equal(row.data.expiryClaim.token, null, "the lease is released, so the next sweep may retry at once");
  assert.ok(diagnostics.some((line) => /expiry pending retry \(audit_unavailable\)/.test(line)), diagnostics.join("\n"));
  assert.ok(diagnostics.every((line) => !/Synthetic|proposal-event/.test(line)), "closed-code diagnostics only");

  // Ineligible throughout: not listed, not approvable, not cancellable, and still live work for restart recovery.
  assert.equal(await gate.approve("s1", id, null), false);
  assert.equal(await gate.reject("s1", id, null), false);
  assert.deepEqual(await gate.list("s1"), []);
  assert.deepEqual(await gate.listForStaff("s1", async () => false), []);
  assert.equal((await gate.liveWork()).proposalIds.has(id), true);
  await gate.cancelAll();
  assert.ok(await rowOf(state, id), "cancelAll cannot reclassify a pending expiry");
  assert.deepEqual(audit.terminals(id), []);
  assert.equal(await gate.sweepExpired(), 0, "the legacy count reports only finalized expiries");

  audit.restore();
  const recovered = await gate.expireDue();
  assert.deepEqual(recovered.outcomes, [{ id, outcome: "finalized" }]);
  assert.equal(await rowOf(state, id), null);
  assert.deepEqual(audit.terminals(id).map((event) => [event.metadata.terminal, event.causationId]), [["expired", "proposal-event-1"]]);
});

test("unit (AC2, AC3): a terminal already recorded before the claim was released is already_finalized, without a second append", async () => {
  const { h, state, audit, gate } = setup();
  const { id } = await proposeRecorded(gate);
  await gate.releaseLocal();
  h.advance(h.ttlMs);
  // A sweeper claimed it, recorded the terminal and stopped before removing the row.
  const [claimed] = await state.claimExpired(APPROVALS_TABLE, { leaseMs: LEASE_MS });
  assert.equal(claimed.id, id);
  await audit.workflow.proposalTerminal({ proposalId: id, terminal: "expired", reason: "timeout", causationId: "proposal-event-1" });
  const appends = audit.calls.terminal;

  assert.deepEqual((await gate.expireDue()).outcomes, [], "a live claim is fenced from other sweepers");
  h.advance(LEASE_MS);
  const result = await gate.expireDue();
  assert.deepEqual(result, { finalized: 0, pendingRetry: 0, alreadyFinalized: 1, dropped: 0, outcomes: [{ id, outcome: "already_finalized" }] });
  assert.equal(audit.calls.terminal, appends, "no second terminal append");
  assert.equal(audit.terminals(id).length, 1);
  assert.equal(await rowOf(state, id), null);
  assert.equal(await state.finishExpired(APPROVALS_TABLE, id, claimed.data.expiryClaim.token), false, "the stale claimer cannot act again");
});

test("unit (AC2): only the current claim token can finish or release an expiry claim", async () => {
  const { h, state } = setup();
  await state.put(APPROVALS_TABLE, { id: "a", owner: "s1", data: { proposalEventId: "e" }, expiresAt: h.now() });
  const [first] = await state.claimExpired(APPROVALS_TABLE, { leaseMs: 10 });
  assert.equal(first.data.expiryClaim.attempts, 1);
  assert.equal(first.expiresAt <= h.now(), true);
  assert.deepEqual(await state.claimExpired(APPROVALS_TABLE, { leaseMs: 10 }), [], "leased");
  h.advance(10);
  const [second] = await state.claimExpired(APPROVALS_TABLE, { leaseMs: 10 });
  assert.equal(second.data.expiryClaim.attempts, 2);
  assert.equal(second.data.expiryClaim.claimedAt, first.data.expiryClaim.claimedAt, "the original decision time is kept");
  assert.notEqual(second.data.expiryClaim.token, first.data.expiryClaim.token);
  assert.equal(await state.releaseExpired(APPROVALS_TABLE, "a", first.data.expiryClaim.token, { reason: "audit_unavailable" }), false);
  assert.equal(await state.finishExpired(APPROVALS_TABLE, "a", first.data.expiryClaim.token), false);
  assert.equal(await state.take(APPROVALS_TABLE, "a", { owner: "s1", anyAge: true }), null, "an internal take cannot steal a claimed expiry");
  assert.equal(await state.releaseExpired(APPROVALS_TABLE, "a", second.data.expiryClaim.token, { reason: "audit_unavailable" }), true);
  assert.equal(await state.finishExpired(APPROVALS_TABLE, "a", null), false);
  const [third] = await state.claimExpired(APPROVALS_TABLE, { leaseMs: 10 });
  assert.equal(third.data.expiryClaim.failures, 1);
  assert.equal(await state.finishExpired(APPROVALS_TABLE, "a", third.data.expiryClaim.token), true);
  assert.deepEqual(await state.list(APPROVALS_TABLE, { anyAge: true }), []);
});

test("unit (AC1): a row with no recorded proposal is dropped without a terminal, and legacy rows expire normally", async () => {
  const { h, state, audit, gate } = setup();
  await state.put(APPROVALS_TABLE, { id: "undurable", owner: "s1", data: { tool: "upsert_patient", params: { name: "X" }, diff: {} }, expiresAt: h.now() });
  // A row written before #232 (no expiryClaim field) with a recorded proposal.
  await state.put(APPROVALS_TABLE, { id: "legacy", owner: "s1", data: { tool: "upsert_patient", params: { name: "Y" }, diff: {}, proposalEventId: "legacy-event",
    executor: EXECUTOR, source: "chat" }, expiresAt: h.now() });
  const result = await gate.expireDue();
  assert.deepEqual(result.outcomes, [{ id: "undurable", outcome: "dropped" }, { id: "legacy", outcome: "finalized" }]);
  assert.deepEqual(audit.terminals("undurable"), []);
  assert.deepEqual(audit.terminals("legacy").map((event) => [event.metadata.terminal, event.causationId]), [["expired", "legacy-event"]]);
  assert.deepEqual(await state.list(APPROVALS_TABLE, { anyAge: true }), []);
});

test("unit (AC1): the original process's agent turn is answered as expired even while the terminal waits for retry", async () => {
  const { h, audit, gate } = setup();
  const { id, outcome } = await proposeRecorded(gate);
  h.advance(h.ttlMs);
  audit.fail();
  assert.deepEqual((await gate.expireDue()).outcomes, [{ id, outcome: "pending_retry" }]);
  assert.deepEqual(await outcome, { approved: false, reason: "staff did not respond before the approval timeout" });
  assert.equal(gate.isLocal(id), false, "the runtime handles are closed");
  audit.restore();
  assert.deepEqual((await gate.expireDue()).outcomes, [{ id, outcome: "finalized" }]);
  assert.equal(audit.terminals(id).length, 1);
});
