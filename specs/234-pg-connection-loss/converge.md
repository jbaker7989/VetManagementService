# Converge: #234 Lost checked-out PostgreSQL connections

**Base:** 04b5977. **Change:** `lib/storage/postgresAuthority.js` (client lifecycle only), plus new tests and a test hook. **Node:** v24.20.0. **PostgreSQL:** 16.15 (disposable shared test service, a throwaway schema or database per test).

## Analyze (spec/plan/tasks consistency)
- Every AC maps to tests at two or more levels (plan.md table). The issue's three required tests correspond to unit "client error between statements" (×4), integration 25P03 and 57P01 (×4), and e2e 25P03 and 57P01 behind `GET /api/patients` (×2).
- One spec/implementation gap was found and closed: the first draft awaited a paused callback (clarification 2). The coordinator review added AC4. A red test was confirmed with the race disabled (`evidence/red-followup-queue.txt`), and the code was then changed.
- No #232 file is touched. `migratePostgres` (deploy job, own client) is unchanged by design.

## AC results
| AC | Tests | Result |
| --- | --- | --- |
| AC1 sanitized STORAGE_UNAVAILABLE, process survives, acquisition through cleanup | unit ×4 between statements, lost `SET search_path`/health; integration ×4; e2e ×2 (503 `{error}`, no driver text, `/livez` 200, no exit) | pass; red on base: Node exit 1 with uncaught 25P03/57P01 |
| AC2 exactly-once release/destroy, listener removed, rollback, sequences, retries, no false or replayed commit, fresh connection | unit: `releases.length === 1`, `listenerCount === 0`, no COMMIT, no afterCommit, COMMIT-time loss rejected and not replayed, post-ack loss kept, 40001 retry; integration: one destroying pool `release` event, contiguous sequences, healthy follow-up | pass |
| AC3 timeout and termination fault evidence, no partial writes, no-secret HTTP error | integration persisted-row checks plus private `cause.code` 25P03/57P01; e2e sanitized body and log without the database name | pass |
| AC4 queue not blocked by a paused callback or beforeCommit | unit barrier ×2; integration rejection while the release barrier is still closed, with a healthy write committed before it opens | pass; red with the race disabled (2 of 2 time out) |

## Evidence
- `evidence/red-unit-integration.txt`: base, unit 9/11 fail, integration 4/4 fail (uncaught FATAL 25P03 and 57P01).
- `evidence/red-e2e.txt`: base, server.js exits with code 1 on both faults.
- `evidence/red-followup-queue.txt`: the AC4 barrier tests time out when the attempt awaits the callback.
- `evidence/green.txt`: 19/19 with PostgreSQL; 13 pass and 2 skips without it; serial regression of 33 PostgreSQL, adapter and lock test files, 249/249.
- `git diff --check`: clean.

## Implementation choices
- Prompt rejection means the abandoned callback may still be running while the queue serves the next transaction. It has no usable client or handle, and its nested authority calls reject because the scope is `lost`. This is the trade-off the coordinator asked for, and it is consistent with the module rule that callbacks keep external side effects outside the transaction.
- An ambiguous COMMIT (connection lost while COMMIT is in flight) is reported as `STORAGE_UNAVAILABLE`, not as committed. The data may in fact be committed. Idempotent request replay (#135) is the existing reconciliation path, and nothing is replayed automatically.
- A connection-class SQLSTATE on a write now maps to `STORAGE_UNAVAILABLE`; before, a coded 57P01 became `STORAGE_WRITE_FAILED`. Both are 503 and both map to `storage_unavailable` or `internal` in `publicError.js`. No caller branches on `STORAGE_WRITE_FAILED` for these codes.

## Unresolved and concerns
- None blocking. One run of HA-03 e2e (PostgreSQL) failed under `--test-concurrency=4` host load. It passed alone on this branch and on base, and in the serial run. This looks like an existing timing sensitivity rather than this change, but Codex may want to watch it in the integrated suite.
- Full `npm test`, the browser, Docker and eval suites were not run here. Codex owns them.
