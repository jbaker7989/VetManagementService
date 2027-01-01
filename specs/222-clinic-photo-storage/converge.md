# #222 convergence

## Red and acceptance checks

Before production edits, `node --test test/patient-photos-unit.test.js` exited 1 with `ERR_MODULE_NOT_FOUND` for the new storage module. The test harness recorded 1 failure and 0 skips.

| Requirements | Passing evidence |
|---|---|
| AC1, AC4 | Unit checks validate SHA-256, both variant limits, metadata and exact bytes. Adapter checks cover immutable rows, clinic-local deduplication and conflicting metadata. |
| AC2, AC3 | Real SQLite and PostgreSQL tests cover guessed IDs, cross-clinic SQL constraints, a concurrent cold SQLite connection, same-clinic retry, a real PostgreSQL serialization retry, and failed audit and metadata inserts. |
| AC5 | Staff store calls and the recovery CLI test reference-only snapshots, retained bytes, original provenance, explicit empty and legacy manifests, duplicate and forged refs, missing and corrupt blobs, and failed restore audit rollback. |
| AC6 | Both adapters are monitored for filesystem writes. SQLite restart and actual previous application writes preserve photos. PostgreSQL passes migration order, previous-release compatibility and verified SQLite-to-PostgreSQL copy. |

## Commands and results

The disposable PostgreSQL 16 fixture was published on loopback with TLS enabled and supplied as `VET_PG_TEST_URL`. SQLite used disposable directories. The photo inputs were synthetic buffers.

| Command | Result |
|---|---|
| `node --test test/patient-photos-*.test.js test/pg-migration-order.test.js` | 15 passed, 0 failed, 0 skipped. Includes 12 story tests and 3 migration regressions. |
| `HA03_DEBUG=1 node --test test/ha03-scheduled-work-e2e.test.js test/patient-photos-*.test.js test/pg-migration-order.test.js` | 16 passed, 0 failed, 0 skipped. Covers the scheduled snapshot regression in addition to all focused story tests. |
| `VET_PG_TEST_CONTAINER=vet-story-222-pg npm run test:storage-guard` | 2,436 passed, 0 failed, 1 skipped, 0 cancelled. The filesystem check passed on 246,738 records. The opt-in `VET_EVAL_LOAD_LOOPS` test was the only skip. |
| `VET_COMPAT_REUSE_NODE_MODULES=1 bash scripts/compat-previous-release.sh ad3a8481917a2b5ec0d4833337194bbd7e4197bd` | 81 passed, 0 failed, 0 skipped. The previous PostgreSQL server also passed its readiness check. |
| `node /tmp/vet-222-sqlite-compat.mjs` | 1 check passed. A database written by the previous app was upgraded and given a photo, read and written by that previous app again, then reopened by the new app with the bytes intact. |
| `npm run --silent check:photo-policy` | Passed. The ADR's clinic-owner approval gate applies to real photos. |
| `node scripts/check-migrations.js` | Passed for all 5 non-grandfathered migrations. |

The clinical behavior digest is `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` and the Rx behavior digest is `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca`. Both match the base. The story changes zero evaluation cases or recordings. Evidence uses local deterministic tests and does not rely on a live evaluation.

The preliminary full run recorded 2,429 passes, 1 failure and 2 skips. Its filesystem policy passed on 244,347 records. The failure was the scheduled shutdown count covered by the existing [#242 flake](https://github.com/jbaker7989/VetManagementService/issues/242). The focused rerun passed. The preliminary skips were the opt-in eval load loop and the PostgreSQL restore-point test, which requires the container name.

The previous application can serve the expanded schema. Perform photo-aware recovery with the new application, and keep blob purge disabled under the ADR. GitHub checks and coordinator review are the remaining merge gates.
