# Analyze #24

Root cause: `lib/assignment.js` decided from `dataStore.listVisits()` (a read transaction) and wrote with a separate
`upsertVisit` write transaction. The module promise queue serialized only one process, so two processes (web + MCP,
or two web replicas on one volume) could both decide "create". A second consequence surfaced by RED: a keyed retry
of a committed check-in was re-decided as an update and fingerprinted as a different operation (409 instead of replay).

Fix consistency check (spec <-> plan <-> tasks <-> code):
- AC1: read/select/create-or-update/revision/event/request row are one `authority.write` (BEGIN IMMEDIATE) in
  `store.assignOpenVisit`; the JS queue is removed; the only pre-transaction check (patient 404 in assignment.js)
  only preserves error precedence and is re-evaluated in the transaction.
- AC2: evidence written by the same `commitChangeIn` helper that `mutate` uses (actions `visit.create/update`,
  revision, request row); fingerprint `visit.assign` over input + principal + clinic; lease fence evaluated after the
  read seam immediately before the decision; clinic resolution before any replay, as in `mutate`.
- AC3: verified by two spawned servers + restart.
No authority-port change was needed (existing `write` is already a cross-process serializable transaction).
Ownership: only lib/assignment.js, new lib/assignmentDecision.js, store.js (`assignOpenVisit`, `commitChangeIn`
extraction from `mutate` with identical behavior, one import, one export), own tests/helper/spec/evidence, plus the
one-line http-disclosure test-double spy noted in tasks.md. No server/auditEvents/storedRecords/legacy/history/package edits.

Limits / residual risk:
- The roster (JSON reference file) is read before the transaction; a roster edit racing a request is not linearized.
- Contention beyond SQLite busy_timeout (5 s) surfaces as 503 STORAGE_BUSY (retryable), never as a duplicate visit.
- The HTTP route mints a fresh request ID per request, so browser-level retries are distinct requests; replay
  semantics are proven at the store boundary.
- The scheduling barrier is opt-in through `createStore({ hooks: { assignmentRead } })`; production never sets it.
