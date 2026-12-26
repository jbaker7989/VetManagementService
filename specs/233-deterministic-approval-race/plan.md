# Plan: #233 Deterministic agent-workflow approval test

## Approach
Test-only change. `lib/` and `server.js` are untouched.

| File | Change |
| --- | --- |
| `test/helpers/approvalRace.js` (new) | `controlledClock({ mockTimers })`: one clock for the gate's injected `now` and, optionally, its mocked `setTimeout` expiry timers (`advance` moves both, `advanceClock` only the durable clock). `observedWorkflow()`: the workflow audit with a "proposal recorded" signal. `raceGate()`: a gate on that clock over a real authority's durable state (memory state without one), a one-hour TTL, and the barriers `recorded()`, `settled(id)` and `terminalOf(id)`. `proposalEvidence(store, id)`: the proposal's terminal events and the mutations it applied. |
| `test/agent-workflow-integration.test.js` | `agentHarness` accepts a given gate and workflow. The old AC3 test (three proposals on a 150 ms TTL, a 5 ms poll, a 148 ms sleep) is replaced by two tests: reject, cancellation and expiry each settle once; and both race orders. The other five tests are unchanged. |
| `test/approval-race-clock-unit.test.js` (new) | Unit: the clock, the recorded barrier, and the deadline boundary for both expiry paths (sweep and in-process timer). |
| `test/approval-race-e2e.test.js` (new) | E2E: `/api/chat` with a scripted model through the real session tools, and `/api/actions/:id/approve` and `/reject`, in both orders over SQLite. |
| `specs/233-…/evidence/delay-observation.mjs` (new) | The delayed-observation preload (AC3). Evidence only; nothing in the suite loads it. |
| `specs/233-…/evidence/trials.sh` (new) | Copy of #217's runner: consecutive `node --test` processes under N busy loops, keeps the first failure. |

## Decisions
1. **Timer control without production changes.** The gate arms a real `setTimeout(expire, ttl)` per proposal and has no timer injection. The integration test enables `t.mock.timers` for `setTimeout` only (scoped to the test and restored after it), so the gate's own timer path fires exactly when the controlled clock reaches the deadline. Promises, SQLite I/O and the other timer APIs stay real. The SQLite authority's only `setTimeout` is a WAL-switch retry at open, which runs before mocked time matters and never under contention in one process.
2. **The e2e does not mock timers.** The HTTP server and `fetch` use timers internally, so the e2e keeps real timers with a one-hour TTL (they cannot fire) and expires through `sweepExpired()` on the injected clock: the server's recovery path.
3. **Ordering precision.** "Approve before expiry" approves at `deadline − 1 ms`; "expiry before approve" advances to exactly the deadline. The unit test pins both sides of that boundary for both paths (the memory and SQLite states treat a row as due when `expiresAt <= now`).
4. **What "the losing decision changes no record" asserts.** A snapshot of the patients and of every `patient.*` audit event id before the losing decision equals the snapshot after it; the losing proposal has no `<id>.apply` mutation; the expired terminal carries no reviewer; no pending row remains; and only the winning approval produced an `approval_approve` HTTP decision event (e2e).
5. **The barrier is not `trace.onRecorded`.** Passing it would make a recording failure reject the agent's promise instead of answering it, changing behaviour the audit-outage test relies on. Wrapping `workflow.proposal` observes without changing the gate.
6. **Old reject, cancel and expire coverage kept** as its own test, now deterministic and stricter (ordered list, exact terminal set and outcomes, no `patient.create`).

## Risks
- `t.mock.timers` replaces the global `setTimeout` for the duration of a test. Tests in the same file run sequentially (node:test default within a file), so no other test sees mocked timers.
- If the gate later gains its own clock or timer injection, the harness should switch to it and drop the mock.
