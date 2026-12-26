# Converge: #178 HA-02 database clock

**Branch:** `r10/178-ha02-db-clock` (from `origin/main` 650b194) · **Depends on:** #177 HA-01, whose ADR is
`docs/devops/adr-ha-01-consistency-and-availability.md`. That ADR is being written in parallel this round and is not
yet on `main`. This item follows its K2 decision: on PostgreSQL every authority transaction reads time with `t.now()`
from the database clock.

## Acceptance criteria → tests

| AC | What | Tests |
|----|------|-------|
| K2 port | `t.now()` returns integer epoch ms and is constant within one transaction. It is in `AUTHORITY_TX_METHODS` and returns a promise. `clockSource` names the clock. | `test/storage-contract/authority.test.js`: "#178 t.now() …" and "every transaction operation returns a promise", both adapters |
| AC1 | Durable state compares against database time. Caller deadlines are rebased so the remaining TTL is kept. `claim`/`transition` pass the transaction time. | unit `test/ha02-db-clock-unit.test.js` (tests 1–4); contract `clock-skew.test.js` "t.now() is the database clock…" and "sessions…" |
| AC2 | Store leases (`leaseTransaction`, `assertHolds`) use `t.now()`: the −5/+5 min hosts never both hold a lease, and fencing works on database time | `clock-skew.test.js` "leases…" |
| AC3 | Agent job claims, lease expiry and retry backoff use transaction time; queued jobs (`commitChangeIn`) use `t.now()` | unit "a job claim and its retry…"; `clock-skew.test.js` "jobs…" |
| AC4 | Pending approvals expire on database time (decided in durable state; `approvalGate.js` unchanged) | `clock-skew.test.js` "approvals…" (`createPendingStore` + `approvalGate.sweepExpired`) |
| AC5 | Skew is sampled on start and on the recovery interval. `/health` on PostgreSQL reports `clock: { source: "database", skewMs }`. Skew over `VET_CLOCK_SKEW_WARN_MS` gives one warning per 10 minutes and never fails readiness. | unit "the skew monitor…"; e2e `test/ha02-health-clock-e2e.test.js` (real `server.js`, SQLite + PostgreSQL, host 5 min fast) |
| AC6 | PostgreSQL-only contract test with two clients at −5/+5 min, skipped with a clear message when `VET_PG_TEST_URL` is unset; plus a SQLite host-clock case | `test/storage-contract/clock-skew.test.js` via `test/ha02-clock-skew.test.js` |

The constitution requires three levels. Unit: `test/ha02-db-clock-unit.test.js` (6). Integration/contract:
`test/storage-contract/clock-skew.test.js` (6) plus the authority contract additions. End-to-end:
`test/ha02-health-clock-e2e.test.js` (2).

## Results

| Command | Result |
|---------|--------|
| RED, before implementation (`evidence/red.log`) | 80 tests, 67 pass, **13 fail** (the new tests) |
| RED for F2/F5 (`evidence/red-f2-f5.log`) | 5 tests, **5 fail** |
| RED for N1 (`evidence/red-n1.log`) | 12 tests, **4 fail** |
| `npm test` with `VET_PG_TEST_URL` (throwaway `postgres:16`, 127.0.0.1) | **1362 / 1362 pass**, 0 fail, 0 skipped (after N1) (`evidence/green-npm-test-pg.log`) |
| `npm test` without PostgreSQL | 1298 tests: 1275 pass, 0 fail, 23 skipped (PostgreSQL-only) (`evidence/green-npm-test-sqlite.log`) |
| `npm run test:eval -- --replay` | PASS: 36 cases, capture 100%, safety 100% (`evidence/green-eval.log`) |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases, all counts full (`evidence/green-eval.log`) |

`test:browser` was not run because there is no UI change. `test:docker` applies only to #190.

## Files outside the item list (coordinator approved)

- `lib/store.js` (msg_56ed060e97cf) changes only on these lines:
  - the `leaseTransaction` time read;
  - the four `assertHolds` call sites;
  - `queuedAt`/`expiresAt`/`nextAt` for the job queued in `commitChangeIn`.

  All of them now use `await t.now()`. Lease fencing lives in the store, so without these lines leases would stay on
  host time.
- `lib/storage/select.js` (msg_f664473b7210) has one line: `clockSource: "database"` on the lazy PostgreSQL wrapper.
  This wrapper is the production path. Without the line, durable state and the skew monitor saw no clock source and
  quietly stayed on the host clock. The PostgreSQL e2e caught this.

## Decisions and notes

- **Validation round (F2, F5; Codex report `r10-codex-validate/specs/round-10-validation/converge.md`).**
  - **F2 (important):** durable state used to rebase *every* `expiresAt` as a host-relative deadline, which included
    the OIDC token's absolute `exp`. A host 5 minutes slow kept the session alive 5 minutes past the signed token's
    expiry, and a host 5 minutes fast refused a live token.
    - Fix: deadlines are now explicit. `ttlMs` is relative to the transaction's time, and `notAfter` is absolute and
      stored as-is, never rebased. When both are given, the earlier one wins.
    - The staff callback stores `{ ttlMs: SESSION_TTL_MS, notAfter: exp }`. It compares `exp` against `state.clock()`
      (database time) and sizes the cookie's Max-Age on that clock. If reading the clock fails, the callback returns
      the same 503 as other storage failures.
    - Only the expiry lines in `lib/staffOidc.js` changed, as the coordinator allowed.
    - Agent job requests (`lib/agents/jobs.js`) also moved to `ttlMs`.
    - A bare `expiresAt` from the callers still outside this item (`sessionRegistry`, `pendingStore`,
      `integrationProposals`, OIDC `oidc_states`) still means "own-clock now() + ttl" and is rebased as before. Each
      of those is relative, so this is correct. Moving them to `ttlMs` is a follow-up that needs their files.
  - **F5 (nit):** `Retry-After` subtracted the host clock from a reset time set on the database clock (360 s or 1 s
    instead of 60 s). `state.hit()` now also returns the transaction time it counted at, and the limiter measures
    the remaining time on that clock.
  - Test-first: `test/ha02-oidc-expiry.test.js` covers both bugs.
    - It runs the real fixture issuer, the signed code flow and the real callback, with a controlled database clock,
      at −5 and +5 min. In both cases a live token signs in, the stored expiry equals `exp` exactly, the session is
      live 1 s before `exp` and gone 1 s after it, and Max-Age matches the remaining database time.
    - It also has unit cases for `ttlMs`/`notAfter`/`touch`/memory state, and `Retry-After` = 60 at both skews.
    - The RED run before the fix had 5 tests and 5 failures (Max-Age 359, a live token refused with 401, Retry-After
      360 and 1): `evidence/red-f2-f5.log`.
- **Second validation pass (N1).** openid-client checked the ID token's exp and nbf against the host's own
  `Date.now()` before the callback read the database clock. A host 5 minutes fast therefore refused a token that
  was still live with a 401.
  - The installed openid-client 6.9.1 has a `clockSkew` setting, but it is fixed when a configuration is created.
    So the callback now reads `state.clock()` first, measures the offset (database time minus the midpoint of
    `Date.now` around the read, in seconds), and validates with a copy of the discovered configuration that has
    `[clockSkew]` set to that offset.
    - The copy keeps the same server metadata, client, insecure-loopback and non-repudiation hooks, timeout and JWKS
      cache. It is cached for the last offset used.
    - The 30 s tolerance is not widened. On a host clock (SQLite or memory state) the offset is 0 and the discovered
      configuration is used unchanged.
  - The library only type-checks `iat` (and refuses one more than an hour old), so the callback refuses an `iat`
    more than 30 s in the future on database time.
  - Signature, issuer, audience, nonce, state and PKCE validation are untouched. `state.clockSource` is new and
    tells the callback whether the offset applies.
  - Test-first: N1 cases in `test/ha02-oidc-expiry.test.js` skew the global `Date.now` by +5 and −5 minutes against
    the real fixture issuer and callback, covering a live token, an expired one and a future `iat`. An unskewed
    control also checks a within-tolerance `iat` and a future `nbf`. The RED run had 12 tests and 4 failures (the
    live token refused when the host is fast, and a future `iat` accepted): `evidence/red-n1.log`.
- **Callers unchanged.** `staffOidc`, `sessionRegistry`, `pendingStore` and `integrationProposals` still pass
  host-clock deadlines. Durable state rebases each one to `t.now() + (expiresAt − host now)` when it stores it, so the
  remaining TTL is kept and every comparison is on database time.
  - Consequence: a stored `expiresAt` (for example the expiry a pending approval displays) is on database time and can
  differ from the host's own clock by up to the skew.
- **`lib/approvalGate.js` is unchanged.** Expiry is decided in durable state with `t.now()`, and the gate's sweep only
  takes rows that durable state reports as expired. The approvals case in `clock-skew.test.js` proves this.
- **`lib/rateLimiter.js` is unchanged.** Its windows are compared inside `hitRateWindow` with the time durable state
  passes, which is now `t.now()`. The limiter's own `now` is used only for the `Retry-After` header.
- **The `/health` body is unchanged on SQLite, and `/readyz` is unchanged everywhere.** #136 made "the SQLite readiness
  body is unchanged" a tested rule, so `clock` appears only on `/health` on PostgreSQL. On SQLite the monitor reports
  `{ source: "host", skewMs: 0 }` internally (unit-tested), but nothing is added to the body.
- **Retries.** `t.now()` is cached per transaction object. `retryTransaction` builds a new transaction for every
  attempt, so a retry after 40001/40P01 reads the clock again (contract-tested).
- **Sampling** uses one read transaction and measures skew from the midpoint of the round trip. A failed sample keeps
  the last value and never throws. Log lines contain only the rounded skew and the threshold, never connection details
  (asserted in both the unit test and the e2e).
- `VET_CLOCK_SKEW_WARN_MS` is documented in `.env.example`. An invalid value (anything other than an integer from 0
  to 86400000) stops startup.

## Not done

- None of the item's scope is left out. The ADR file belongs to #177, so it may land after this branch. The citation
  above uses its agreed path.
