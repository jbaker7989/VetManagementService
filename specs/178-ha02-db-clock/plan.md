# Plan: #178 HA-02 database clock

## Design
1. **Port** (`lib/storage/authorityPort.js`): document `now()` and `clockSource`; add `now` to `AUTHORITY_TX_METHODS`.
2. **PostgreSQL** (`createTx`): `now()` runs the K2 query once and caches the promise for the handle. `attempt()` builds
   a fresh tx per attempt, so a serialization retry re-reads the clock. The write lock is taken before the callback,
   so the time is read after every earlier writer committed. `clockSource = "database"`.
3. **SQLite** (`createTx`): `now()` returns `Date.now()`; `clockSource = "host"`.
4. **Durable state** (`lib/durableState.js`): `at(t)` = `t.now()` when `authority.clockSource === "database"`, else the
   injected `now()`. Rows written with a caller deadline are rebased: `expiresAt' = at + (expiresAt − now())`, keeping
   the remaining TTL the caller meant (callers in staffOidc, sessionRegistry, pendingStore, integrationProposals and
   jobs stay unchanged). `claim(decide)` and `transition(change)` pass `at` as the second argument; `claim` returns
   `now: at` with the row. New `clock()` reads `at` in a read transaction (used for skew sampling and `liveRunIds`).
5. **Leases** (`lib/store.js`, pre-approved by the coordinator): `leaseTransaction` reads `const now = await t.now()`;
   the four `assertHolds` call sites pass `await t.now()`; `commitChangeIn` job rows use `t.now()`.
   `lib/leases.js`: comments only (no shared host clock assumption).
6. **Jobs** (`lib/agents/jobs.js`): claim decision uses the transaction time from `state.claim`; `finish` computes
   `nextAt` from the transition's time; staleness uses the claim's time; `liveRunIds` uses `state.clock()`; `request`
   rows are rebased by durable state.
7. **Skew** (`lib/clockSkew.js`, new): `createClockMonitor({ authority, env, log, hostNow })` with `sample()` and
   `status()`. `server.js`: create it in `createApp` (option `clock`), add `clock` to the `/health` body on PostgreSQL only (SQLite and `/readyz` bodies unchanged, #136), expose it on
   `app.locals.clock`; in `start()`, sample on startup and in the recovery interval.
8. **Rate limiter**: windows already compare inside `hitRateWindow` with the `now` durable state passes, which becomes
   `at(t)`; `lib/rateLimiter.js` only uses `state.now` for the Retry-After header (not a stored comparison): unchanged.

## Test plan (TDD)
- **Unit** `test/ha02-db-clock-unit.test.js`: durable state rebase and `at` selection with a fake database-clock
  authority; jobs claim decision uses transaction time; clock monitor status, threshold, 10-minute throttle, invalid
  env.
- **Contract** `test/storage-contract/authority.test.js`: `now` returns a promise, an integer epoch ms near the host,
  constant within one transaction; `clockSource` reported.
- **Integration** `test/storage-contract/clock-skew.test.js` (run through `test/ha02-clock-skew.test.js`): two
  PostgreSQL clients ±5 min for leases, sessions, jobs and approvals; SQLite host-clock case; PG `now` equals the
  database clock and a retry re-reads it.
- **End-to-end** `test/ha02-health-clock-e2e.test.js`: `GET /health` through the real app keeps the SQLite body
  unchanged, reports `clock` on PostgreSQL (database, sampled skew; `/readyz` unchanged), and a large skew logs one warning without failing readiness.
