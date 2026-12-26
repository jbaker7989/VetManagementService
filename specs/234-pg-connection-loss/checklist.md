# Checklist: #234 requirements quality and completion

## Requirements
- [x] Each AC is testable and mapped to at least one test (plan.md table).
- [x] The error contract is explicit: `STORAGE_UNAVAILABLE`, 503, fixed message. The private `cause` keeps the SQLSTATE.
- [x] The commit edge cases are explicit: loss before COMMIT, during COMMIT (ambiguous) and after an acknowledged COMMIT.
- [x] Retry semantics are unchanged for `40001`/`40P01`, and connection loss is never retried.
- [x] Ownership boundaries are stated: #234 owns the client lifecycle, and #232's expiry primitives are untouched.

## Lifecycle invariants (verified by tests)
- [x] A listener is present from acquisition until the pool takes the client back, then removed (unit `listenerCount` = 0).
- [x] Exactly one release per checkout; lost clients are released with an error (destroyed) (unit `releases.length === 1`; integration pool `release` event).
- [x] No COMMIT is sent on a lost transaction; `afterCommit` does not run (unit).
- [x] A paused callback or `beforeCommit` does not hold the queue (unit AC4 barriers; integration rejection before the release barrier opens, with a healthy write during the pause).
- [x] Process survival: the integration test process and the spawned server.js keep running (`/livez` 200, no exit).

## Test discipline (constitution II/III)
- [x] Tests were written before the implementation, and red was observed for the expected reason on base 04b5977.
- [x] There is at least one new test at each level: unit (13), integration (4), end-to-end (2).
- [x] Only synthetic data and disposable PostgreSQL schemas and databases are used, and no connection URL appears in evidence.
