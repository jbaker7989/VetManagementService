# #217 Deterministic approval expiry regression

**Issue:** [#217](https://github.com/jbaker7989/VetManagementService/issues/217) · **Round:** 12 · **Priority:** P2 · **Points:** 1
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-12.md`, section "#217 Remove timing from the durable-state regression". #217 owns its test harness. It changes no production code.

## Story
As a maintainer, I want the durable-state approval regression to pass or fail on behaviour, not on machine load, so that a red run means a real settle or expiry defect.

## Acceptance criteria
Issue criteria verbatim (I1 to I4), followed by the round plan's traceable criteria (AC1 to AC4). AC*n* refines I*n*.

- **I1** The test no longer depends on wall-clock timing. It waits on an observable event or drives expiry only through the injected clock, not a fixed real sleep.
- **I2** The test still proves both behaviours: the second process cannot settle an already-settled proposal, and expiry is recorded exactly once by the sweep across the two processes.
- **I3** The test passes 200 times in a row under CPU load (for example `node --test --test-concurrency=8` alongside a busy loop), on SQLite and on PostgreSQL.
- **I4** No other test in `test/durable-state-*.test.js` uses a real sleep shorter than its timer's slack by less than 10×; any that do are fixed the same way.

- **AC1** Replace timing slack with recorded/settled barriers and deterministic expiry. Use injected time where supported, or seed the durable expiry against transaction time where required. Force the old ordering failure in red evidence rather than depending on machine load.
- **AC2** Retain both checks: two processes cannot settle one proposal, and concurrent or repeated sweeps record one terminal expiration. Assert durable state and terminal audit counts.
- **AC3** Run 200 consecutive trials for each authority under CPU load. Report exact commands, counts and resource settings. Give each trial its own fixtures and preserve the first failure.
- **AC4** Audit all `test/durable-state-*.test.js` sleeps for timing-window dependence. Replace vulnerable waits with observable state transitions and record why any remaining waits are safe.

## Root cause (found while reproducing; corrects the issue's "likely cause")
The old test gave the gates an injected clock (`now: () => clock`), but `createDurableState({ authority })` read the real host clock. The pending row's deadline was `clock₀ + 50 ms`, which is wall-clock time, and the sweep compared it with the real time.
1. If more than 50 ms of real time passed before process B's `reject`, proposal One had already expired, and `reject` returned false. This is the load failure. The red evidence (R1) forces it with a 60 ms block.
2. `clock += 1000` had no effect on the durable sweep. Only the 80 ms real sleep made proposal Two due. Without it the sweep returns 0 (R2).
3. Each gate also armed a real 50 ms in-process expiry timer per proposal. If proposal Two was slow to record, One's timer could fire before `releaseLocal()` (R1b).

## Clarifications (recorded decisions)
- **Test-only correction.** The plan prefers one. Production expiry is already transaction-time based (#178). The defect is in the harness. `lib/` is unchanged.
- **Per-authority deadline control.** On SQLite (host clock) the gate and its durable state share one injected clock, and the test advances it to the deadline. PostgreSQL decides expiry on `clock_timestamp()` and cannot be injected, so the harness seeds each pending row's `notAfter` with a database clock reading (`state.clock()`) through the public `touch` primitive. Any later sweep transaction reads a time at or after it.
- **In-process timers.** The gates use a one-hour TTL so their real expiry timers cannot fire during a test (`releaseLocal()` also clears them). The in-process timer path is not what #217 tests. The sweep path is.
- **Forced ordering.** `stall(ms)` blocks the thread with `Atomics.wait`, so timers and I/O are held back as on a descheduled process. The new tests stall for 120 ms between steps. That is more than twice the old 50 ms TTL and the old 80 ms sleep. If the new tests depended on real time, they would fail deterministically.
- **Concurrent sweeps.** PostgreSQL sweeps run concurrently (`Promise.all`) on two authorities. SQLite sweeps take turns, as in the original test, because one `node:sqlite` connection waits synchronously for another's file lock in the same thread. Both also assert that repeated sweeps record nothing.
- **"Consecutive" trials.** Each trial is a separate `node --test` process run one after another, with `--test-concurrency=8` and 10 busy loops (one per core). Each test creates its own temp directory or PostgreSQL schema and roles.

## Out of scope
- Production approval-gate or durable-state changes (#151 owns approval version checks).
- Tests outside `test/durable-state-*.test.js`.
