// #232 integration: real SQLite and PostgreSQL 16 authorities (VET_PG_TEST_URL), two "processes" over one clinic
// authority, and a real database failure of the terminal append (a fixture trigger on audit_events). The expiry
// decision survives the failure and a process stopped after its claim, restart recovery leaves it alone, and two
// sweepers converge on exactly one expired terminal linked to the original proposal. Deterministic: expiry and lease
// lapse come from the harness clock (SQLite) or seeded database-clock deadlines (PostgreSQL). Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { recoverInterruptedWorkflows } from "../lib/workflowAudit.js";
import { APPROVALS_TABLE, expiryHarness, stall } from "./helpers/approvalExpiry.js";
import { ADAPTERS, DESK, twoProcesses } from "./helpers/durableAdapters.js";
import { terminalFaultFor } from "./helpers/auditFault.js";

const RECOVERY = { type: "system", id: "recovery-test" };

async function proposeRecorded(gate, patientId, name) {
  let id;
  await new Promise((resolve) => gate.propose("s1", "upsert_patient", { id: patientId, name }, "chat", undefined, { onRecorded: (event) => { id = event.id; resolve(); } }));
  await gate.whenRecorded(id);
  return id;
}
const proposalEvent = async (store, id) => (await store.listAuditEvents({ requestId: id })).find((event) => event.action === "workflow.proposal");
const terminals = async (store, id) => (await store.listAuditEvents({ requestId: id })).filter((event) => event.action === "workflow.proposal_terminal");
const rowOf = async (state, id) => (await state.list(APPROVALS_TABLE, { anyAge: true })).find((row) => row.id === id) ?? null;
const sum = (results, key) => results.reduce((total, result) => total + result[key], 0);
// Restart recovery as server.js runs it: stored proposals (any age) are live work.
async function restartRecovery(store, gate) {
  const live = await gate.liveWork();
  return recoverInterruptedWorkflows({ dataStore: store, actor: RECOVERY, isLive: ({ proposalId, runId }) => live.proposalIds.has(proposalId) || live.runIds.has(runId) });
}

for (const [name, factory, skip] of ADAPTERS) {
  // The reported defect, with only the pre-#232 gate API: a failed terminal append must not be counted or lose the row.
  test(`integration (${name}): reproduction - a sweep whose terminal append fails neither counts it nor loses it`, { skip, timeout: 60000 }, async (t) => {
    const { fixture, first } = await twoProcesses(t, factory);
    const fault = terminalFaultFor(fixture);
    t.after(() => fault.remove());
    const patient = await first.upsertPatient({ name: "Synthetic Pointer", species: "dog", owner: { name: "Owner" } }, { source: "ui", actor: DESK });
    const h = expiryHarness();
    const state = h.state(first.authority);
    const gate = h.gate(first, state, { diagnostics: () => {} });
    const id = await proposeRecorded(gate, patient.id, "Synthetic Pointer Renamed");
    await gate.releaseLocal();
    await h.expirePending(state);
    stall();
    await fault.install();
    assert.equal(await gate.sweepExpired(), 0, "a failed terminal append is not an expiry");
    assert.ok(await rowOf(state, id), "the expired proposal is still durably recoverable");
    await fault.remove();
    const restarted = h.gate(first, state);
    assert.equal((await restartRecovery(first, restarted)).closedProposals, 0, "restart recovery does not cancel it");
    assert.equal(await restarted.sweepExpired(), 1, "the next sweep records the missing expiration");
    assert.deepEqual((await terminals(first, id)).map((event) => event.metadata.terminal), ["expired"]);
  });

  test(`integration (${name}): a failed terminal append stays a recoverable expiry, and two sweepers record exactly one terminal`, { skip, timeout: 60000 }, async (t) => {
    const { fixture, first, second } = await twoProcesses(t, factory);
    const fault = terminalFaultFor(fixture);
    t.after(() => fault.remove());
    const patient = await first.upsertPatient({ name: "Synthetic Collie", species: "dog", owner: { name: "Owner" } }, { source: "ui", actor: DESK });
    const h = expiryHarness();
    const diagnostics = [];
    const stateA = h.state(first.authority), stateB = h.state(second.authority);
    const options = { diagnostics: (line) => diagnostics.push(line) };
    const a = h.gate(first, stateA, options), b = h.gate(second, stateB, options);
    const id = await proposeRecorded(a, patient.id, "Synthetic Collie Renamed");
    const proposal = await proposalEvent(first, id);
    await a.releaseLocal();
    await h.expirePending(stateA);
    stall();

    await fault.install();
    const failed = await a.expireDue();
    assert.deepEqual(failed.outcomes, [{ id, outcome: "pending_retry" }], "a failed attempt is not reported as finalized");
    assert.equal(failed.finalized, 0);
    assert.deepEqual(await terminals(second, id), [], "the database rejected the terminal");
    const row = await rowOf(stateB, id);
    assert.ok(row, "the expiry decision is durable on the shared authority");
    assert.deepEqual([row.data.expiryClaim.attempts, row.data.expiryClaim.failures, row.data.expiryClaim.lastFailure, row.data.expiryClaim.token],
      [1, 1, "audit_unavailable", null]);
    assert.ok(diagnostics.some((line) => /approval: expiry pending retry \(audit_unavailable\)/.test(line)), diagnostics.join("\n"));
    assert.ok(diagnostics.every((line) => !/injected|Synthetic|SQLITE|terminal fault/i.test(line)), "no driver text in diagnostics");

    // Still ineligible on both processes, and a second failing sweep is still only a pending retry.
    for (const gate of [a, b]) {
      assert.equal(await gate.approve("s1", id, null), false);
      assert.equal(await gate.reject("s1", id, null), false);
      assert.deepEqual(await gate.listForStaff("s1", async () => false), []);
    }
    assert.deepEqual((await b.expireDue()).outcomes, [{ id, outcome: "pending_retry" }]);
    assert.equal((await rowOf(stateA, id)).data.expiryClaim.failures, 2);

    // Restart recovery (process B) treats the pending expiry as live work, never as a cancellation.
    assert.equal((await restartRecovery(second, b)).closedProposals, 0);
    assert.deepEqual(await terminals(first, id), []);

    await fault.remove();
    stall();
    // SQLite in-process "replicas" take turns on the file lock; PostgreSQL sweeps race on the same authority.
    const swept = name === "SQLite" ? [await a.expireDue(), await b.expireDue()] : await Promise.all([a.expireDue(), b.expireDue()]);
    assert.equal(sum(swept, "finalized"), 1, JSON.stringify(swept));
    assert.equal(sum(swept, "pendingRetry"), 0, JSON.stringify(swept));
    assert.deepEqual([...(await a.expireDue()).outcomes, ...(await b.expireDue()).outcomes], [], "nothing is left to sweep");

    const recorded = await terminals(first, id);
    assert.deepEqual(recorded.map((event) => [event.metadata.terminal, event.metadata.reason, event.causationId]), [["expired", "timeout", proposal.eventId]],
      "exactly one expired terminal linked to the original proposal");
    assert.equal(await rowOf(stateA, id), null);
    assert.equal(await b.approve("s1", id, null), false);
    assert.equal((await second.findPatient({ id: patient.id })).name, "Synthetic Collie", "no clinical record changed");
  });

  test(`integration (${name}): a process stopped after its expiry claim is recovered as expired after restart, not cancelled`, { skip, timeout: 60000 }, async (t) => {
    const { first, second } = await twoProcesses(t, factory);
    const patient = await first.upsertPatient({ name: "Synthetic Beagle", species: "dog", owner: { name: "Owner" } }, { source: "ui", actor: DESK });
    const h = expiryHarness();
    const leaseMs = 50;
    const stateA = h.state(first.authority), stateB = h.state(second.authority);
    const a = h.gate(first, stateA, { expiryLeaseMs: leaseMs });
    const id = await proposeRecorded(a, patient.id, "Synthetic Beagle Renamed");
    const proposal = await proposalEvent(first, id);
    await a.releaseLocal();
    await h.expirePending(stateA);
    stall();

    // Process A claims the expiry and stops before recording anything: nothing of A runs after this point.
    const claimed = await stateA.claimExpired(APPROVALS_TABLE, { leaseMs });
    assert.deepEqual(claimed.map((row) => row.id), [id]);

    // Restart (process B with a fresh gate): recovery leaves it, and the sweep cannot take it while A's lease is live.
    const b = h.gate(second, stateB, { expiryLeaseMs: leaseMs });
    assert.equal((await restartRecovery(second, b)).closedProposals, 0);
    assert.equal(await b.approve("s1", id, null), false);
    if (name === "SQLite") assert.deepEqual((await b.expireDue()).outcomes, [], "the claim's lease is still live");
    h.advance(leaseMs);
    stall(leaseMs * 3);
    assert.deepEqual((await b.expireDue()).outcomes, [{ id, outcome: "finalized" }]);
    assert.deepEqual((await terminals(second, id)).map((event) => [event.metadata.terminal, event.causationId]), [["expired", proposal.eventId]]);
    assert.equal((await restartRecovery(second, b)).closedProposals, 0, "a later recovery finds nothing to cancel");
    assert.deepEqual((await terminals(second, id)).length, 1);
    assert.equal(await rowOf(stateB, id), null);
    assert.equal((await second.findPatient({ id: patient.id })).name, "Synthetic Beagle");
  });
}
