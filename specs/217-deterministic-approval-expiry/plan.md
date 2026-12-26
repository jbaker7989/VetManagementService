# Plan: #217 Deterministic approval expiry regression

## Approach
This is a test-only change. `lib/` and `server.js` are untouched, so it cannot conflict with #151's approval writes or #179/#186's `server.js` work.

| File | Change |
| --- | --- |
| `test/helpers/approvalExpiry.js` (new) | `expiryHarness()`: one injected clock for gates and durable state, `gate()` with a one-hour TTL, `expirePending(state)` (advance the host clock, or seed `notAfter` from the database clock), `stall(ms)` (`Atomics.wait`), `terminalsOf(store, id)`. |
| `test/helpers/durableAdapters.js` (new) | `ADAPTERS` (SQLite always, PostgreSQL 16 with `VET_PG_TEST_URL`) and `twoProcesses(t, factory)`: two stores, each with its own authority connection, on one clinic directory or one fresh schema. |
| `test/durable-state-integration.test.js` | Replaces the timing-based settle/expiry test with a deterministic one that runs per authority. The other tests are unchanged. |
| `test/durable-state-expiry-unit.test.js` (new) | Clock boundary and harness behaviour on memory state and on a database-clock stub. |
| `test/durable-state-expiry-e2e.test.js` (new) | Two HTTP apps over one authority (both adapters): approve over HTTP, cross-replica refusal, sweep expiry. |
| `specs/217-…/evidence/trials.sh` (new) | AC3 runner: consecutive `node --test` processes under N busy loops. It records counts and keeps the first failure. |

## Interfaces used (public, unchanged)
- `createApprovalGate({ store, state, timeoutMs, now })`, `propose(..., { onRecorded })`, `whenRecorded`, `whenSettled`, `releaseLocal`, `reject`, `approve`, `sweepExpired`.
- `createDurableState({ authority, now })`: `clockSource` (`host` or `database`), `clock()`, `list`, `touch(table, id, { owner, notAfter })`.
- Barriers: `onRecorded` and `whenRecorded` (the proposal is durable and decidable), `whenSettled` (the terminal is recorded), and the `sweepExpired()` return count. No barrier is a timer.

## Deadline control per authority
- **SQLite / memory (`clockSource: "host"`):** the pending row's deadline is `now() + ttl` on the injected clock. `expirePending` adds `ttl`. The row is due exactly at its deadline (`expires_at <= now`), and the unit test pins both sides of that boundary.
- **PostgreSQL (`clockSource: "database"`):** `expirePending` reads `state.clock()` (`clock_timestamp()`) and touches each pending row with `notAfter` set to that reading. The sweep's own transaction reads a later `clock_timestamp()`, so the row is due. If a row was already taken, the harness throws rather than passing silently.

## AC4 audit of `test/durable-state-*.test.js` (base 57f4870)
| File | Wait or timer | Verdict |
| --- | --- | --- |
| `durable-state-integration.test.js` | `setTimeout(resolve, 80)` against a 50 ms gate TTL. That is 1.6× slack, below 10×. | **Vulnerable. Removed.** Replaced by the harness (no sleep). |
| `durable-state-integration.test.js` | The other tests' gates use `timeoutMs: 60000` and sessions use `idleMs: 60000` on the real clock, with no sleep. | Safe. Nothing waits for them. Each test finishes in tens of ms (at most 0.2 s under load), so the slack is over 300×. |
| `durable-state-integration.test.js` | `once(server, "listening")` | Event, not a sleep. |
| `durable-state-unit.test.js` | `setTimeout(() => {}, 0)` is a runtime handle that `durableAction` must drop. It is cleared on the next line. | Not a wait. Safe. |
| `durable-state-unit.test.js` | Rate-limiter, session and pending-store windows (100 to 1000 ms) | Injected `now`. No real time. Safe. |
| `durable-state-replicas-e2e.test.js` | Waits on child stdout `data` and `exit` events. Gate TTL 120 s, rate window 60 s, test timeout 120 s. | Events, not sleeps. The four rate-limited requests finish in well under 1 s against a 60 s window (over 60× slack). Safe. |
| `durable-state-expiry-*.test.js` (new) | `stall(120)` blocks deliberately. Gate TTL is 1 h. | Not a wait for a condition. It forces adverse ordering. Correctness does not depend on its length (TTL ÷ stall = 30 000×). |

## Risks
- `Atomics.wait` on the main thread is allowed in Node, though not in browsers. It is used only in tests.
- In the PostgreSQL concurrent sweep, either replica may win. The assertion is order-free (`[0, 1]` sorted).
