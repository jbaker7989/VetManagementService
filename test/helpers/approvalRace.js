// #233: deterministic approve-versus-expiry ordering for the agent-workflow tests. Nothing here waits for real time:
// - one controlled clock drives both halves of an approval's deadline: the gate's injected `now` (its durable pending
//   row is due at now() + ttl, and the sweep reads the same clock) and, when the test owns the timers, the gate's
//   in-process expiry timer (node:test mock timers, setTimeout only). advance() moves both together.
// - barriers replace polling: recorded() resolves with each proposal's id once its proposal event is durable and the
//   gate can decide it, and settled(id) resolves with its terminal once the decision is recorded and delivered.
// The TTL is long (an hour), so a real expiry timer could never fire within a test even when timers are not mocked.
// Synthetic data only.
import { createApprovalGate } from "../../lib/approvalGate.js";
import { createDurableState, createMemoryState } from "../../lib/durableState.js";
import { createWorkflowAudit, agentExecutor } from "../../lib/workflowAudit.js";

export const RACE_TTL_MS = 60 * 60 * 1000;
export const RACE_START = Date.parse("2026-12-26T09:00:00.000Z");

// The controlled clock. With mockTimers (a node:test context), the gate's setTimeout-based expiry timers are mocked
// and fire only when advance() reaches them; other timer APIs stay real. advanceClock() moves only the durable clock
// (another replica's sweep decides while this process's timer has not fired).
export function controlledClock({ start = RACE_START, mockTimers } = {}) {
  let time = start;
  if (mockTimers) mockTimers.mock.timers.enable({ apis: ["setTimeout"] });
  return {
    now: () => time,
    advance(ms) {
      time += ms;
      mockTimers?.mock.timers.tick(ms);
    },
    advanceClock(ms) { time += ms; },
  };
}

// FIFO barrier: values pushed before anyone waits are kept, waiters before values are queued.
function barrier() {
  const values = [], waiters = [];
  return {
    push(value) { const waiter = waiters.shift(); if (waiter) waiter(value); else values.push(value); },
    next() { return values.length ? Promise.resolve(values.shift()) : new Promise((resolve) => waiters.push(resolve)); },
  };
}

// The workflow audit with a "proposal recorded" signal. The gate's own whenRecorded(id) then waits for the stored row
// to become decidable, so a proposal handed out by recorded() can be approved, rejected or cancelled at once.
export function observedWorkflow({ dataStore, executor = agentExecutor(null) }) {
  const workflow = createWorkflowAudit({ dataStore, executor });
  const proposals = barrier();
  const proposal = workflow.proposal;
  return {
    workflow: {
      ...workflow,
      async proposal(input) {
        const event = await proposal(input);
        proposals.push(input.proposalId);
        return event;
      },
    },
    nextProposal: () => proposals.next(),
  };
}

// A gate on the controlled clock over a real authority's durable state (memory state without one), with barriers.
export function raceGate({ store, authority, clock, workflow, executor, ttlMs = RACE_TTL_MS }) {
  const state = authority ? createDurableState({ authority, now: clock.now }) : createMemoryState({ now: clock.now });
  const observed = workflow ? { workflow, nextProposal: null } : observedWorkflow({ dataStore: store, executor });
  const gate = createApprovalGate({ store, state, workflow: observed.workflow, executor, timeoutMs: ttlMs, now: clock.now });
  const terminals = new Map();
  const waiting = new Map();
  gate.onSettled((id, { terminal }) => {
    terminals.set(id, terminal);
    waiting.get(id)?.forEach((resolve) => resolve(terminal));
    waiting.delete(id);
  });
  return {
    gate, state, ttlMs, workflow: observed.workflow,
    // Resolves with the next proposal's id once it is durable and decidable.
    async recorded(nextProposal = observed.nextProposal) {
      const id = await nextProposal();
      await gate.whenRecorded(id);
      return id;
    },
    // Resolves with the proposal's terminal once it is recorded and the agent's promise is answered.
    async settled(id) {
      const terminal = terminals.get(id) ?? await new Promise((resolve) => waiting.set(id, [...(waiting.get(id) ?? []), resolve]));
      await gate.whenSettled(id);
      return terminal;
    },
    terminalOf: (id) => terminals.get(id) ?? null,
  };
}

// Durable evidence for one proposal: its terminal events (newest last) and every record mutation it caused.
export async function proposalEvidence(store, id) {
  const all = await store.listAuditEvents({ limit: 10000 });
  return {
    terminals: all.filter((event) => event.action === "workflow.proposal_terminal" && event.requestId === id),
    mutations: all.filter((event) => /^(patient|visit)\./.test(event.action) && event.requestId === `${id}.apply`),
  };
}
