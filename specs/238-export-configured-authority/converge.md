# Converge: #238 Clinic export reads the configured authority

**Base:** `r14/plan` 4cf9e13. **Branch:** `r14/238-export-configured-authority`. **Change:** `scripts/export.js` plus new tests. `lib/storage/select.js`, the store and the authorities are unchanged. **Node:** v24. **PostgreSQL:** a throwaway `postgres:16` Docker container on a random local port, removed afterwards.

## AC results
| AC | Evidence | Result |
| --- | --- | --- |
| I1 / AC1 | Unit (conflicting data, one read transaction, SQLite fingerprint unchanged); PostgreSQL integration; fake-driver and real PostgreSQL 16 e2e via `npm run export` | Met. Only "PostgreSQL patient" is exported, `data.exported` lands in PostgreSQL, and the SQLite file and its WAL/SHM are byte-identical |
| I2 / AC2 | Unit: unready, mismatch and unbound authority. Integration: PostgreSQL success-audit failure, unwritable `--out`, unmigrated database with no DDL; SQLite mismatch. E2E: unreachable PostgreSQL | Met. Refusals create no files and no SQLite database, contain no URL, password, user or host, and drop the driver cause. Permissions are `0700`/`0600` |
| I3 / AC3 | SQLite integration (default, explicit, production explicit); existing #137 tests; e2e D3 | Met. SQLite is unchanged in development. D3: production needs an explicit `VET_STORAGE` |
| I4 / AC4 | Unit, integration on both adapters, command-line e2e with conflicting records | Met |

## Commands and counts (`evidence/green.log`)
- Red: the new tests on the unchanged code ran 15 tests: 4 pass, 11 fail, 0 skipped (`evidence/red.log`).
- Targeted with PostgreSQL (the new files plus `test/no-json-copies.test.js`): 30 tests, 30 pass.
- Targeted without PostgreSQL: 27 tests, 25 pass, 2 skipped (the PostgreSQL-only cases).
- `npm test` without PostgreSQL: 1555 tests, 1518 pass, 0 fail, 37 skipped. Two of the skips are #238's; the rest already existed.
- `VET_PG_TEST_URL=<pg-url> npm test`: 1637 tests, 1637 pass, 0 fail, 0 skipped.
- `git diff --check`: clean.

## Follow-up: nested `--out` cleanup (AC2)
- Before the fix, failure cleanup removed only the last segment of a new `--out`, so new parent directories remained. It now removes exactly the directories the export created, deepest first and only while empty.
- Red: 2 tests, 0 pass, 2 fail. Targeted without PostgreSQL: 29 tests, 27 pass, 2 skipped. `npm test` without PostgreSQL: 1557 tests, 1520 pass, 0 fail, 37 skipped. `git diff --check`: clean.

## V-8: leftover `.clinic-id` marker
- Reproduced. Export succeeded with an unbound authority because the store migrated the marker into the binding and renamed it. Export now refuses a marker before opening storage and leaves it untouched (D2a).
- Red: 3 tests, 0 pass, 3 fail. Export tests: 35/35 with PostgreSQL; without it, 31 tests, 29 pass, 2 skipped. `npm test` without PostgreSQL: 1586 tests, 1548 pass, 0 fail, 38 skipped. `git diff --check`: clean.
- Remaining window: the marker check runs just before the store opens. A marker created by another process in that instant would still be migrated by the store. Closing that needs a read-only binding API in `lib/store.js`, which #238 doesn't own.

## CI flake (PR #240): "terminating connection due to administrator command"
- **Cause, in the #238 test fixture:** `pool.end()` resolves before each backend has gone. `throwawayPostgres`'s `DROP DATABASE ... WITH (FORCE)` could then terminate a closing client, and the late error packet reached pg-pool's idle listener. pg-pool re-emits that error on the pool, which had no `error` listener, so it became an uncaught exception. Node's test runner charged it to whichever test or hook was running: the next PostgreSQL test, or the same test's remaining `t.after` hooks.
- **Fix, `test/helpers/exportFixtures.js`:** before the forced drop, the fixture waits (bounded) until `pg_stat_activity` shows no backends for the database. Every fixture pool gets an `error` listener that ignores errors only once that pool is ending, and rethrows otherwise. No retries.
- **Red:** the stress script failed 7 of 15 runs. The deterministic fixture test (an `error` on an ended pool's idle client) failed. **Green:** stress 0 of 15; export tests 36/36 with PostgreSQL.
- **Outside #238:** `test/snapshots-archive-db-e2e.test.js` (#140) has the same pattern and failed the same way in 2 of 4 full local PostgreSQL runs. HA-03 failed on a timing assertion in 2 of 4 runs under host load and passed 3/3 alone.

## Open items
- **D3 follow-up:** once SEC-03a's startup refusal of SQLite in production lands (deprecation 6), export should refuse production SQLite too.
- **TLS for the clinic check:** a clinic-bound PostgreSQL export (`VET_CLINIC_ID` set) needs `VET_PG_SSL=require|verify-full` (`readStorageConfig`). The real PostgreSQL tests use a TLS-less local container, so the clinic-binding check on PostgreSQL is covered with the fake driver (unit and e2e), not on real PostgreSQL 16.
