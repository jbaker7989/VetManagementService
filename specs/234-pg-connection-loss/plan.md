# Plan: #234 Lost checked-out PostgreSQL connections

## Design
All changes are in `lib/storage/postgresAuthority.js`.

1. **`checkout()` lease** replaces `connect()`/`queryOn()`. It attaches an `error` listener immediately after `pool.connect()` and records the first loss, `lease.lost`. pg emits the backend FATAL and then the socket end, and only the first is kept. After a loss, `lease.query` fails every statement with the lost error. `lease.release(err)` is idempotent. A lost or broken client is released with an error, so the pool destroys it. The listener comes off after `client.release`, by which point the pool has re-attached its own idle listener, so a listener is always present. `lease.onLost` lets the owner react: the transaction cuts off its handle, and the advisory lock is marked lost.
2. **`attempt()`** races the callback and `beforeCommit` against the loss with `unlessLost`. On loss, the handle is deactivated, the serialize scope is marked `lost` (nested authority calls from the abandoned callback reject with `STORAGE_UNAVAILABLE`), and the attempt rejects with `storageUnavailable(lease.lost)`. The abandoned promise gets a no-op `catch`. Lost state is checked again before COMMIT, which handles callbacks that swallowed the error. COMMIT is not raced: once it is sent, its own result decides. ROLLBACK is skipped on a lost or broken client. A statement rejected with a connection-class SQLSTATE before the `error` event marks the client broken, so it is destroyed rather than pooled.
3. **`toStorageError`**: connection-class SQLSTATEs map to `STORAGE_UNAVAILABLE` before the busy and write-failed rules.
4. **`verify()`** and **`acquireLock()`** use the lease. The lock's previous `on('error')` and `off` pair becomes `lease.onLost`, and its release stays exactly-once through the lease.
5. **Owned pool**: `pool.on('error', noop)` when the adapter builds its own pool.

## Tests (TDD order: written first, red on base, then green)
| Level | File | AC |
| --- | --- | --- |
| Unit | `test/pg-connection-loss-unit.test.js`: controlled `EventEmitter` client and pool. Read and write × 25P03 and 57P01 between statements (rejection, listener removed, one destroying release, no COMMIT, no afterCommit, fresh client next); swallowed error; loss while awaiting non-database work; loss during COMMIT; loss after acknowledged COMMIT; 40001 retry still works with single releases; lost `SET search_path` and health client; unaffected request on another authority; callback and beforeCommit paused indefinitely (AC4) | AC1, AC2, AC4 |
| Integration | `test/pg-connection-loss-integration.test.js`: real PostgreSQL 16, a throwaway schema and NOLOGIN app role per test, a pool tagged by `application_name`. 25P03 write and read via `idle_in_transaction_session_timeout=300`; 57P01 write and read via `pg_terminate_backend` from a separate fixture connection. Checks persisted rows (no partial state, contiguous sequences), the private cause code, a single destroying `release` pool event, prompt rejection while the callback is still paused, and a healthy follow-up on a fresh connection | AC1, AC2, AC3, AC4 |
| End-to-end | `test/pg-connection-loss-e2e.test.js` with `test/helpers/pg-pause-hooks.js`: real `server.js` (`--import` hook pauses transactions after BEGIN while a fault file exists) on a throwaway database. `GET /api/patients` gets a sanitized 503 `{error}` for 25P03 and for 57P01, the process stays live (`/livez`), and the next request and `/readyz` succeed. The log does not contain the database name | AC1, AC3 |

## Risks
- Prompt rejection lets the abandoned callback run concurrently with the next queued transaction. Mitigation: its handle and nested calls fail fast, it has no client (the client is destroyed), and callbacks must already keep external side effects outside the transaction (module header).
- E2E fault timing depends on a 300 ms server timeout against a 1500 ms pause (5× margin). Termination uses the paused backend's pid and does not depend on timing.
