# Spec: HA-02 use the database clock for leases, expiries and job claims on PostgreSQL (#178)

**Feature:** #170 HA-001 · **Depends on:** #177 HA-01 (`docs/devops/adr-ha-01-consistency-and-availability.md`, written
in parallel this round) · **Round plan:** `plan-dev-round-10.md`, section "#178 HA-02" and shared contract K2.

## User story
As an operator, I want every lease, expiry and claim decided by one clock, so that replicas on hosts with skewed
clocks can never both hold a lease or expire a session early.

## Contract K2 (owned by this story)
Every authority transaction handle gets `t.now()`, returning epoch milliseconds:
- **PostgreSQL:** the database's clock, read once per transaction with
  `SELECT (extract(epoch from clock_timestamp()) * 1000)::bigint` and cached for that transaction (a retried
  transaction gets a new handle and so reads the clock again). Writes read it after taking the writer lock.
- **SQLite:** `Date.now()` (one host by design).
- Each authority also reports `clockSource`: `"database"` (PostgreSQL) or `"host"` (SQLite).

Callers that decide leases, expiries or claims inside a transaction use `t.now()` on a database-clock authority, never
their injected `now`. The injected `now` stays for SQLite tests and for values no other replica compares.

## Acceptance criteria
- **AC1 Durable state on database time.** On PostgreSQL every expiry check in `lib/durableState.js` (get, take, list,
  count, addCapped, touch, claim, takeExpired, sweep, rate-limit hit) compares against `t.now()` of the same
  transaction. A deadline a caller computed on its own clock (`expiresAt = now() + ttl`) is stored as the same remaining
  time on database time, so a session, OIDC state, chat session, pending intake, pending approval or proposal outcome
  created on a slow host is not expired early by any replica. `claim` and `transition` pass the transaction's time
  to their decision callbacks. SQLite keeps the injected host clock.
- **AC2 Leases on database time.** `lib/store.js` `leaseTransaction` (acquire, status, check, renew, release, recover,
  expired) and every `assertHolds` fencing check read `t.now()` inside the write. Two clients on one PostgreSQL
  database with host clocks −5 and +5 minutes never both hold a lease: neither can acquire or recover a live lease the
  other holds.
- **AC3 Job claims on database time.** `lib/agents/jobs.js` claim, `leaseUntil`, backoff `nextAt` and staleness use
  the database time of the claiming or finishing transaction (backoff stays 1 and 5 minutes). Jobs queued in
  `commitChangeIn` take `queuedAt`/`nextAt`/`expiresAt` from `t.now()`. A job leased by one client is not claimed by the
  other before the database-time lease ends.
- **AC4 Approval expiry on database time.** Pending approvals expire on database time (decided in durable state; the
  approval gate's sweep takes only rows expired by database time). `lib/approvalGate.js` needs no change.
- **AC5 Skew is reported.** On PostgreSQL the server samples `dbNow − Date.now()` on start and on the existing recovery
  interval. On PostgreSQL `GET /health` includes `clock: { source: "database", skewMs }` (`skewMs` is `null` before the
  first sample). The monitor reports `{ source: "host", skewMs: 0 }` on SQLite, but, following #136's rule that the
  SQLite readiness body is unchanged, `/health` adds the field only on PostgreSQL. `/readyz` is unchanged. Above `VET_CLOCK_SKEW_WARN_MS` (default 2000, integer 0..86400000,
  invalid stops startup; documented in `.env.example`) one warning with the rounded skew is logged, at most once per 10
  minutes. Skew never fails readiness.
- **AC6 Contract test.** `test/storage-contract/clock-skew.test.js` (PostgreSQL only, skipped clearly without
  `VET_PG_TEST_URL`) runs two clients on one database with injected host clocks of −5 and +5 minutes and proves: no
  double lease holder, no early session expiry, no early job claim, approval expiry on database time. A SQLite case
  shows the host clock is still used.

## Non-functional rules
- No new storage table or migration. `now` is added to `AUTHORITY_TX_METHODS`, implemented on both adapters and
  covered by `test/storage-contract/authority.test.js`.
- One extra query per PostgreSQL transaction that asks for the time (cached); none for transactions that do not.
- Skew messages are value-free apart from the rounded skew in milliseconds; no connection details.

## Validation follow-up (F2, F5)

- **AC7 Absolute deadlines are never rebased.** Durable state rows take `ttlMs` (relative to the transaction's time)
  or `notAfter` (absolute, stored as-is), or both, in which case the earlier one wins. A staff session is stored as
  `{ ttlMs: SESSION_TTL_MS, notAfter: token exp }`. The token's `exp` is checked on database time. At −5 and +5
  minutes of host skew, a live token signs in and the session never outlives `exp`.
- **AC8 Retry-After is measured on the window's clock.** The limiter subtracts the hit's own transaction time from
  `resetAt`, so a 60 s window says `Retry-After: 60` at either skew.
- **AC9 Token validation runs on database time (N1).** The callback reads the database clock before validating the
  ID token. It gives openid-client the measured offset (database time minus the host's `Date.now`) as its
  `clockSkew`, so exp and nbf are checked on database time with the unchanged 30 s tolerance. The library only
  type-checks `iat`, so the callback refuses an `iat` more than 30 s in the future on database time. Signature,
  issuer, audience, nonce, state and PKCE checks are unchanged. With `Date.now` 5 minutes fast or slow, a live token
  is accepted, an expired one is refused, and a future-issued one is refused.
