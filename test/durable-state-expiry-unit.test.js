// #217 unit tests: approval expiry is decided by the injected clock or a seeded deadline, never by real time.
// In-memory durable state, a stub store and a stub workflow recorder. No database, no network, synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { APPROVALS_TABLE, LONG_TTL_MS, STALL_MS, expiryHarness, stall } from "./helpers/approvalExpiry.js";

const EXECUTOR = { type: "system", id: "agent", clinicId: null, role: "service" };

function recorder() {
  const terminals = [];
  let events = 0;
  return {
    terminals,
    workflow: {
      executor: EXECUTOR,
      async proposal() { events++; return { eventId: `event-${events}` }; },
      async proposalTerminal({ proposalId, terminal }) { terminals.push([proposalId, terminal]); },
    },
  };
}

async function proposeRecorded(gate, name) {
  let id;
  await new Promise((resolve) => gate.propose("s1", "upsert_patient", { name, species: "dog" }, "chat", undefined,
    { onRecorded: (event) => { id = event.id; resolve(); } }));
  await gate.whenRecorded(id);
  return id;
}

test("unit (AC1): a proposal is pending 1 ms before its injected-clock deadline and expires exactly once at it, whatever the real delay", async () => {
  const h = expiryHarness();
  const state = h.state();
  const { workflow, terminals } = recorder();
  const gate = h.gate({ findPatient: async () => null }, state, { workflow });
  const id = await proposeRecorded(gate, "Synthetic Pup");
  await gate.releaseLocal();
  assert.equal(gate.timeoutMs, LONG_TTL_MS, "the in-process expiry timer cannot fire during the test");

  stall(STALL_MS); // longer than the old 50 ms TTL: real time alone must not expire anything
  h.advance(h.ttlMs - 1);
  assert.equal(await gate.sweepExpired(), 0, "1 ms before the deadline nothing is due");
  assert.deepEqual((await state.list(APPROVALS_TABLE)).map((row) => row.id), [id], "still pending");
  assert.deepEqual(terminals, []);

  h.advance(1);
  assert.equal(await gate.sweepExpired(), 1, "due exactly at the deadline");
  assert.equal(await gate.sweepExpired(), 0, "a repeated sweep finds nothing");
  assert.deepEqual(await state.list(APPROVALS_TABLE, { anyAge: true }), [], "the durable row is gone");
  assert.deepEqual(terminals, [[id, "expired"]], "one terminal expiration");
  assert.equal(await gate.approve("s1", id, null), false, "an expired proposal cannot be approved");
});

test("unit (AC1): expirePending moves the injected host clock to the deadline and makes every pending row due", async () => {
  const h = expiryHarness({ ttlMs: 5000 });
  const state = h.state();
  await state.put(APPROVALS_TABLE, { id: "a", owner: "s1", data: { n: 1 }, expiresAt: h.now() + 5000 });
  const before = h.now();
  assert.deepEqual(await h.expirePending(state), { clock: "host", seeded: 0 });
  assert.equal(h.now(), before + 5000);
  assert.deepEqual((await state.takeExpired(APPROVALS_TABLE)).map((row) => row.id), ["a"]);
});

test("unit (AC1): on a database clock expirePending seeds each deadline from a transaction-time reading and leaves the host clock alone", async () => {
  const h = expiryHarness();
  const touched = [];
  const state = {
    clockSource: "database",
    async list(table) { assert.equal(table, APPROVALS_TABLE); return [{ id: "a", owner: "s1" }, { id: "b", owner: "s2" }]; },
    async clock() { return 1234567; },
    async touch(table, id, options) { touched.push([table, id, options]); return true; },
  };
  const before = h.now();
  assert.deepEqual(await h.expirePending(state), { clock: "database", seeded: 2 });
  assert.equal(h.now(), before, "the host clock does not decide database-clock expiry");
  assert.deepEqual(touched, [
    [APPROVALS_TABLE, "a", { owner: "s1", notAfter: 1234567 }],
    [APPROVALS_TABLE, "b", { owner: "s2", notAfter: 1234567 }],
  ]);
  state.touch = async () => false;
  await assert.rejects(h.expirePending(state), /taken before its deadline was seeded/, "a lost row is a test failure, not a silent pass");
});
