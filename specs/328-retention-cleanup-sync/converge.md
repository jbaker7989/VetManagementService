# Verification for #328

| Criterion | Result | Evidence |
|---|---|---|
| AC1 | Published retention cleanup removes the attempt's copy before flushing the parent. A failed flush records a closed phase and errno. | U1, U2, I1, I2 and E1 |
| AC2 | The CLI emits one fixed cleanup warning in text or JSON and exits nonzero. The losing attempt reports failure even when a competing import committed. | E1 and E2 |
| AC3 | Six new automated cases cover isolated retention, SQLite integration and the npm operator command. | [Test mapping](tasks.md) |

The tests-only checkpoint is `52f9141`. On the unchanged implementation, the observed filesystem sequence ended at removal, combined errors had no cleanup record, and the CLI suppressed the warning or exited zero on a duplicate attempt.

| Run | Command | Tests | Pass | Fail | Skip |
|---|---|---:|---:|---:|---:|
| Red | `node --test test/legacy-retention-cleanup-sync-328-{unit,integration,e2e}.test.js` | 6 | 0 | 6 | 0 |
| Green | `node --test test/legacy-retention-cleanup-sync-328-{unit,integration,e2e}.test.js` | 6 | 6 | 0 | 0 |
| Adjacent | `VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:62194/postgres node --test test/legacy-*.test.js test/*retention*.test.js test/backups.test.js test/storage-authority.test.js test/storage-e2e.test.js` | 167 | 167 | 0 | 0 |

Local tests ran on Node v24.20.0 with a disposable PostgreSQL 16 container for the adjacent suite. `git diff --check origin/main` passed.

The review traced all removals of published copies through the shared sync, checked that the ledger's committed copy survives an after-commit error, and checked retry with an actual stale staging directory. The #295 fault tests now inject a one-time publish-sync fault so they cover successful cleanup. The new tests exercise a separate cleanup-sync failure. Unsupported directory operations remain best effort on the platforms that raise the existing compatibility errors. POSIX permission failures now propagate.
