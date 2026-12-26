# Plan: #232 Fenced, durable approval expiry

## Design
1. **Storage primitives (expiry-specific, `lib/durableState.js`, durable and memory).** All three are limited to `pending_approvals`, and each runs in one authority write transaction:
   - `claimExpired(table, { limit, leaseMs, id?, anyAge? })`. Without `id`, it takes up to `limit` due rows with the existing `takeExpiredState` (the authority's time rule) and writes them back in the same transaction. Rows that are unclaimed, or whose lease has lapsed, get a fresh claim with a new token, `leaseUntil = now + leaseMs`, `attempts + 1`, the original `claimedAt`, and `expiresAt` clamped to now. Rows with a live lease are written back unchanged and move to the back of the queue. With `id`, it claims that row only. With `anyAge`, it also claims a row that is not yet due (the owner's timer).
   - `finishExpired(table, id, token)` deletes the row only if `token` still holds the claim.
   - `releaseExpired(table, id, token, { reason })` keeps the row, clears the token, sets `leaseUntil = now`, and records `failures + 1` and `lastFailure` (a closed code).
   - `take(..., { anyAge: true })` returns null for a claimed row.
   The adapters are unchanged. The primitives use only the existing `getState`, `putState`, `deleteState` and `takeExpiredState`. PostgreSQL writes are SERIALIZABLE behind the chain-head lock, and SQLite writes use `BEGIN IMMEDIATE`, so claims are linearized.
2. **Pending store (`lib/pendingStore.js`).** Entries expose `expiryClaim` beside `item`, never inside it, so hydrated actions and `durableAction` never carry it. It adds pass-throughs for `claimExpired`, `finishExpired` and `releaseExpired`.
3. **Gate (`lib/approvalGate.js`).** `settleExpiry(claimed)` is shared by the sweep and the owner's timer:
   - It uses the local runtime action if this process holds it (its agent turn is answered and its timer cleared), or else hydrates one from the row.
   - It waits for an in-flight proposal recording. If the proposal was never durable, it removes the row and settles the turn: `dropped` (the earlier behavior).
   - If a terminal is already recorded, it removes the row with no append: `already_finalized`.
   - Otherwise it records `expired` through `finish()`. On success it removes the row: `finalized`. On a `REQUEST_CONFLICT` (a different terminal is durable), it removes the row: `already_finalized`. On any other failure it releases the claim and logs `approval: expiry pending retry (<code>)`: `pending_retry`. The agent's turn is still answered as expired.
   - `expireDue()` returns the counts and the per-row outcomes. `sweepExpired()` returns `finalized`. The timer path `expire()` claims its own row with `{ id, anyAge: true }` and otherwise falls back to `settledElsewhere`, which now reports `expired` when another process holds the claim.
4. **Restart recovery.** No change is needed. `liveWork()` lists every stored row of any age, so a claimed row is live work and `recoverInterruptedWorkflows` never cancels it. The next sweep finishes it.

## Exactly-one terminal argument
- Claims are linearized and token-fenced, so two sweepers never hold the same live claim.
- If a lease lapses mid-append, a duplicate append carries the same fingerprint (actor, causation, reason and source come from the same row). The store returns the earlier event, so only one row is ever written.
- A terminal already durable at retry time is detected before the append.

## Files
`lib/durableState.js`, `lib/pendingStore.js` and `lib/approvalGate.js` (approval lifecycle and expiry primitives, owned by #232). Test fixtures: `test/helpers/auditFault.js` (new) and `test/storage-contract/postgresFactory.js`, which additionally exposes `owner` and `schema` for fixture-only triggers. No change to `server.js`, `lib/storage/postgresAuthority.js` or `lib/storage/sqliteAuthority.js`, so there is no overlap with #234 or #211.

## Test strategy (constitution II and III)
| Level | File | Proves |
| --- | --- | --- |
| Unit | `test/approval-expiry-recovery-unit.test.js` (6 tests, memory state, explicit clock, stub recorder with audit idempotency and injected failure) | finalized, pending-retry and already-finalized outcomes; token fencing; dropped and legacy rows; agent turn answered (AC1, AC2, AC3) |
| Integration | `test/approval-expiry-recovery-integration.test.js` (3 tests × SQLite and PostgreSQL 16, two stores per authority, real DB trigger fault) | reproduction of the defect; failed append then recovered, with two sweepers racing; exactly one terminal with causation; restart recovery; a process stopped after its claim (AC1, AC2, AC3) |
| E2E | `test/approval-expiry-recovery-e2e.test.js` (real `server.js`, stub model, chat proposal, SQLite trigger, SIGKILL, restart) | the normal workflow, an interrupted expiry, restart, one durable expiry, ineligibility, unchanged clinical data (G1 to G3) |
