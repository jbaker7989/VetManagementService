# Tasks and acceptance mapping (#139)

- [x] Read the constitution, the round 9 plan (#139, K1, K3, K5) and issue #139.
- [x] Clarify scope with the coordinator. Approved, wiring only: `lib/store.js` (read-only `authority` property),
  `lib/agentSession.js` (durable state into the process approval gate), `lib/eval/approver.js` and
  `lib/eval/worker.js` (await the now-async gate API), and `await` in existing tests that call the async APIs.
- [x] Write spec and plan, then the failing tests (unit, contract on both adapters, integration, two-replica e2e).
- [x] Record the failing-first run (below, `evidence/red.log`).
- [x] Port: `STATE_TABLES`, ten operations in `AUTHORITY_TX_METHODS`; SQLite DDL and operations; PostgreSQL
  `003-durable-state.sql` (six tables and an `UNLOGGED rate_windows`) and operations (AC1, AC2).
- [x] `lib/durableState.js` (authority-backed and in-memory, same async interface).
- [x] OIDC states and staff sessions (AC3, AC4), session registry (AC4), pending store (AC5), approval gate (AC6),
  integration outcomes (AC7), rate limiter (AC8), `server.js` wiring, the sweep on the recovery interval and the
  removal of the shutdown `cancelAll` (AC6, AC9).
- [x] Docs: the AUD-001 guide no longer states the one-replica limitation (AC11).
- [x] Run every required suite; converge; one local commit.

| Level | Test | Acceptance |
|---|---|---|
| Unit | `test/durable-state-unit.test.js` (5): OIDC state row has no plaintext state, nonce or verifier, is useless without the state and detects tampering; staff session key is a hash; the durable action view keeps every data field (K3 `baseVersion`) and drops runtime handles; memory state single use, expiry, order, per-owner cap; two limiters on one state share a window and scopes stay apart; registry and pending store share one state | AC3, AC5, AC6, AC8 |
| Contract (SQLite and PostgreSQL) | `test/storage-contract/authority.test.js` (+4, and the port-inventory test): row shape, expiry, owner filter, insertion order kept by upsert, update never creates, owner-checked single-use take, allowlisted tables only, rows survive reopen; a take is single use across two authorities; rate windows count, reset and are shared across two authorities; the sweep removes expired rows (not pending approvals) and `takeExpiredState` takes each expired approval once | AC1, AC2, AC8, AC9 |
| Integration | `test/durable-state-integration.test.js` (6): the store exposes its authority read-only; a chat session survives a restart and is resumed by a second process, a previewed upload is confirmed by the second process and refused on the first; a pending approval survives a restart, restart recovery leaves it open, the new process lists, describes and approves it with one `approved` terminal; two processes cannot both reject one proposal and the sweep records `expired` once; an MCP outcome is readable and decidable after a restart and reports `approved` with the record; `server.js` has no `cancelAll(` and its recovery interval runs the state sweep and the gate expiry | AC4, AC5, AC6, AC7, AC9 |
| End-to-end | `test/durable-state-replicas-e2e.test.js` (1, needs `VET_PG_TEST_URL`): two app processes (`test/helpers/replica-child.js`) on one PostgreSQL schema as the unprivileged app role, real authorization-code flow against the loopback OIDC fixture: a sign-in begun on A completes on B; the cookie works on both; the callback replayed on either is refused; a chat session from A resumes on B; three chat requests per window across both replicas, the fourth is 429; an MCP proposal queued on A survives A's clean shutdown and is listed, approved and reported `approved` by B; a third replica whose staff mapping drops the subject refuses the durable session; sign-out on B ends the session | AC3, AC4, AC6, AC7, AC8, AC10 |

## Failing-first evidence

Run before any implementation (Node 24, PostgreSQL 16 in a throwaway container, `evidence/red.log`):

```
node --test test/durable-state-unit.test.js test/durable-state-integration.test.js test/durable-state-replicas-e2e.test.js \
  test/storage-contract.test.js test/postgres-authority.test.js
tests 60, pass 47, fail 13
  unit, integration: ERR_MODULE_NOT_FOUND lib/durableState.js
  e2e: replica child exits, ERR_MODULE_NOT_FOUND lib/durableState.js
  SQLite and PostgreSQL contract, "every transaction operation returns a promise":
    AssertionError: declared port inventory must be covered
  SQLite and PostgreSQL contract, the four durable-state tests: STATE_TABLES is not iterable;
    tx.putState is not a function (take, sweep); tx.hitRateWindow is not a function (rate windows)
```

## Final results

See converge.md.
