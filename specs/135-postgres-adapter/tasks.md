# Tasks and acceptance mapping: #135

- [x] Read the constitution, the round 8 plan (#135, K2, K3), the round 7 #135 section and issue #135.
- [x] Review the uncommitted round 7 Codex work against them (findings in plan.md).
- [x] Write the failing tests first and record the run (below).
- [x] Rewrite the migration and the adapter: writer lock before snapshot, gap-free sequences, typed round trips, error mapping, `postgresHealth`, draining `close()` (AC1–AC3, AC5).
- [x] Shared contract on PostgreSQL 16 in Docker as the app role; CI test-job service (AC4).
- [x] actionlint and the audit gate with `pg` added.
- [x] Required suites, converge, one local commit; stop the local container (coordinator-approved dependency-guard pin included).

| Level | Test | Acceptance |
|---|---|---|
| Unit | `PostgreSQL unit: bounded retry of 40001 / 40P01`, `ordinary failures are never retried` | AC2 |
| Unit | `connection failures become generic storage errors without driver text` | AC5 |
| Unit | `postgresHealth reports failure without connection details or error text` (down, non-PG, hung) | AC5 |
| Unit | `close() drains the pool exactly once` | AC5 |
| Integration | Shared contract (`test/storage-contract/authority.test.js`) on PostgreSQL, including the new `rolled-back writes leave committed log sequences contiguous` (also on SQLite) | AC1–AC4 |
| Integration | Independent authorities serialise chain heads, event order and contiguous sequences; replay one idempotent request under cross-process contention | AC2 |
| Integration | Retries roll back whole callbacks, and afterCommit never replays; read snapshots are consistent and read-only | AC2 |
| Integration | Grants and triggers each reject UPDATE/DELETE/TRUNCATE as app role and owner; no DDL; K3 clinic_id write-once; checksum drift fails `ready()` and re-migration | AC3 |
| Integration | `postgresHealth` reports `migrationVersion: 1`, then fails closed on checksum drift | AC5 |
| End-to-end | `createStore` patient mutation with audited request survives reopening on PostgreSQL | AC1, AC4 |

## Failing-first evidence

**Round 7 (Codex):** `node --test test/postgres-authority.test.js` ran before the adapter existed: 1 test, 0 pass, 1 fail, `ERR_MODULE_NOT_FOUND` (evidence/failing-first-round7.log).

**Round 8 (Claude):** the new tests ran against the unchanged Codex adapter, on a local `postgres:16` container as the app role:

```
VET_PG_TEST_URL=… node --test test/postgres-authority.test.js test/storage-contract.test.js
tests 47, pass 42, fail 5 (evidence/failing-first-round8.log)
✖ PostgreSQL contract: rolled-back writes leave committed log sequences contiguous   (3 !== 2: identity gap; SQLite passes)
✖ PostgreSQL integration: independent adapters replay one idempotent request under contention
    STORAGE_WRITE_FAILED, cause 23505 duplicate key "audit_events_event_id_key" (stale snapshot behind FOR UPDATE)
✖ PostgreSQL integration: postgresHealth reports the migration version and fails closed on drift   (not exported)
✖ PostgreSQL unit: postgresHealth reports failure without connection details or error text      (not exported)
✖ PostgreSQL unit: close() drains the pool exactly once                                        (supplied pool never ended)
```

The first attempt failed at import, because `postgresHealth` was not exported. The test now imports the module namespace, so each test fails on its own.

## Final results
See converge.md.
