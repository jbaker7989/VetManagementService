# Spec: #234 Handle lost checked-out PostgreSQL connections

**Issue:** [#234](https://github.com/jbaker7989/VetManagementService/issues/234) (Bug, P1). **Base:** 04b5977. **Plan:** round 13, "#234 Handle lost checked-out PostgreSQL connections".

## Story
As an operator, I want a PostgreSQL connection lost during a checked-out transaction to fail the affected operation while the app remains able to serve healthy connections.

## Defect (reproduced on base)
`pg-pool` listens for a client's `error` event only while the client is idle. When the backend ends a checked-out session between statements, the client emits `error` with no listener and Node exits 1. Two ways this happens: `idle_in_transaction_session_timeout` (SQLSTATE `25P03`) and `pg_terminate_backend` (`57P01`). The caller gets no rejected operation. Reproduced with real PostgreSQL 16.15 at the integration and end-to-end levels, and with a controlled client emitter at the unit level (`evidence/red-*.txt`).

## Acceptance criteria
From the issue, refined by the round-13 plan:

- **AC1.** A lost checked-out connection during a read or write rejects the operation with the existing sanitized `STORAGE_UNAVAILABLE` contract (StorageError, 503, "Clinic storage unavailable") and leaves the Node process running. This covers the whole path from acquisition (including `SET search_path`) through cleanup. A successful commit does not race disposal, and a callback's later rejection is never left unhandled.
- **AC2.** The affected client is released or destroyed exactly once, and its listener is removed on every path. Normal rollback, stable sequence generation and bounded retries of `40001`/`40P01` still work. A failed or ambiguous commit is never reported as successful or replayed. A fresh connection serves the next transaction.
- **AC3.** Fault tests cover a database timeout (`25P03`) and termination of the checked-out backend (`57P01`) between statements. No partial writes persist. The public HTTP error carries no driver diagnostics. Faults are confined to the disposable PostgreSQL test service.
- **AC4 (coordinator follow-up, msg_6eee885b9942).** A lost transaction must not block the serialized authority queue. If the callback or `beforeCommit` stays paused indefinitely, the operation still rejects promptly with `STORAGE_UNAVAILABLE` and the lost handle is invalidated at once. A fresh transaction succeeds before the paused work resumes, and the late settlement cannot replay, commit, release again or start new authority operations. An outcome whose COMMIT was already acknowledged is preserved.

## Clarifications (Spec Kit clarify)
1. *Which error contract for a lost write: `STORAGE_WRITE_FAILED` or `STORAGE_UNAVAILABLE`?* Use `STORAGE_UNAVAILABLE`, as the issue states. Connection-class SQLSTATEs (`08xxx`, `57P01`-`57P05`, `25P03`, `25P04`) map to unavailable even on writes. Before this change, a coded `57P01` on a write became `STORAGE_WRITE_FAILED`.
2. *Wait for the callback or reject immediately?* Reject immediately. The first draft waited for the callback, and the coordinator review (AC4) showed that a paused callback could block the queue. The abandoned callback is observed (never unhandled), its handle fails fast, and its nested authority calls reject.
3. *Loss after COMMIT is acknowledged?* The commit stands and is reported as committed, and `afterCommit` runs. The client is destroyed rather than returned to the pool.
4. *Loss during COMMIT (ambiguous)?* Reject with `STORAGE_UNAVAILABLE`. It is never retried or replayed and `afterCommit` never runs. Callers already treat a rejected write as not committed, and the idempotent request replay (#135) is the safe way to resolve it.
5. *Retry?* Connection loss is not retryable. Only `40001` and `40P01` replay the callback, unchanged.
6. *Scope.* Client lifecycle in `lib/storage/postgresAuthority.js` (`checkout`, `verify`, `attempt`, `acquireLock`'s lease). `migratePostgres` (deploy job) and #232's expiry primitives are untouched. The adapter's own pool, built from a `connectionString`, gains an idle `error` listener. A supplied pool keeps its owner's listener (`select.js` already logs one).

## Non-goals
Reconnect or replay of the lost operation, pool sizing, changes to the HTTP error mapping (`publicError.js` already maps 503 to `storage_unavailable`), and #232 expiry durability.
