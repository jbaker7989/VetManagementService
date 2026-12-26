// #217: deterministic approval expiry for the durable-state tests. Expiry is never decided by how long a real
// sleep lasted. A proposal expires only when the test says so:
// - host clock (SQLite, memory): the gate and its durable state share one injected clock, and expirePending()
//   moves that clock to the proposals' deadline;
// - database clock (PostgreSQL, #178): the clock cannot be injected, so expirePending() seeds each pending row's
//   deadline with a database clock reading. Any later sweep transaction reads a time at or after that deadline.
// The gate's TTL is long (an hour), so its in-process expiry timers never fire during a test. stall() blocks the
// thread to stand in for a loaded or descheduled process; it is how the tests force the old ordering. Synthetic only.
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createDurableState, createMemoryState } from "../../lib/durableState.js";

export const APPROVALS_TABLE = "pending_approvals";
export const LONG_TTL_MS = 60 * 60 * 1000;
// Longer than the old test's 50 ms gate TTL and its 80 ms sleep, and 30 000 times shorter than LONG_TTL_MS.
export const STALL_MS = 120;
export const START = Date.parse("2026-12-26T09:00:00.000Z");

// Blocks this thread for ms of real time. Timers, I/O and other promises wait until it returns.
export function stall(ms = STALL_MS) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function expiryHarness({ ttlMs = LONG_TTL_MS, start = START } = {}) {
  let time = start;
  const now = () => time;
  return {
    ttlMs,
    now,
    advance(ms) { time += ms; },
    // One "process": a durable state over its own authority (memory when none), on the shared injected clock.
    state(authority) { return authority ? createDurableState({ authority, now }) : createMemoryState({ now }); },
    gate(store, state, options = {}) { return createApprovalGate({ store, state, timeoutMs: ttlMs, now, ...options }); },
    // Makes every proposal made since the last advance due for the sweep, without waiting. Returns how it did it.
    async expirePending(state) {
      if (state.clockSource !== "database") {
        time += ttlMs;
        return { clock: "host", seeded: 0 };
      }
      const rows = await state.list(APPROVALS_TABLE);
      const at = await state.clock();
      for (const row of rows) {
        if (!await state.touch(APPROVALS_TABLE, row.id, { owner: row.owner, notAfter: at })) {
          throw new Error("expirePending: a pending approval was taken before its deadline was seeded");
        }
      }
      return { clock: "database", seeded: rows.length };
    },
  };
}

export async function terminalsOf(store, id) {
  return (await store.listAuditEvents({ requestId: id }))
    .filter((event) => event.action === "workflow.proposal_terminal").map((event) => event.metadata.terminal);
}
