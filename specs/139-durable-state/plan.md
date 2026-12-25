# Plan: #139 durable state

## Design
- **One small generic port, seven tables.** The six state tables share a shape: `id` (primary key), `seq` (insertion
  order, max+1 under the writer lock), `owner`, `data` (JSON text on SQLite, `jsonb` on PostgreSQL) and
  `expires_at` (ms epoch). Table names come from the fixed `STATE_TABLES` allowlist in `authorityPort.js`, so
  adapters never interpolate a caller value. Operations: `putState`, `getState`, `takeState`, `listState`,
  `countState`, `deleteState`, `takeExpiredState`, `sweepState`, plus `hitRateWindow` for `rate_windows`.
- **`lib/durableState.js` (new)** wraps an authority: `createDurableState({ authority })`. `createMemoryState()`
  gives the same async interface in memory for injected test doubles and evals with no authority. Every
  store takes a `state` option, falling back to memory.
- **Wiring.** `createStore` exposes its `authority` (read-only). `createApp` builds one durable state over
  `dataStore.authority` and hands it to OIDC, the session registry, pending intakes, rate limiters and integration
  proposals. `lib/agentSession.js` gives the process approval gate the same durable state.
- **Approval gate.** The pending store holds the durable view of each action (every own field except runtime handles:
  latch, timer, promises, callbacks), so fields added later (K3 `baseVersion`) are kept. A process keeps local
  runtime handles only for proposals it created, so it can resolve the agent's promise. Every claim is the atomic
  durable take, so two replicas can never settle one proposal twice. A proposal that is only in the database
  (another replica, or before a restart) is rebuilt from its row and applied with the same code path.
  `sweepExpired()` takes expired rows and records their `expired` terminal exactly once.
- **Recovery.** `start()` passes `isLive` a set of the pending proposal and run ids read from the table, so restart
  recovery leaves still-pending proposals open. The shutdown `cancelAll` is removed.
- **Sweep.** `sweepExpired` in `start()` (the existing recovery interval) also runs the state sweep and the gate's
  expiry.

## Files
As listed for #139 in the plan, plus the four approved wiring edits (`lib/store.js`, `lib/agentSession.js`,
`lib/eval/approver.js`, `lib/eval/worker.js`) and `await` in existing tests that call the now-async APIs.
New: `lib/durableState.js`, `lib/storage/migrations/pg/003-durable-state.sql`, tests and the replica child helper.

## Tests (TDD)
| Level | File | AC |
|---|---|---|
| Unit | `test/durable-state-unit.test.js` | AC3, AC6, AC8 |
| Contract (both adapters) | `test/storage-contract/authority.test.js` | AC1, AC2, AC9 |
| Integration | `test/durable-state-integration.test.js` | AC4, AC5, AC6, AC7, AC8, AC9 |
| End-to-end | `test/durable-state-replicas-e2e.test.js` (two app processes on one PostgreSQL) | AC3, AC4, AC8, AC10 |
