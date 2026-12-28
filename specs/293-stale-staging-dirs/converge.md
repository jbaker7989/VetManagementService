# Converge for #293

| AC | Requirement | Unit (`test/legacy-stale-staging-293-unit.test.js`) | Integration (`test/legacy-stale-staging-293-integration.test.js`) | End to end (`test/legacy-stale-staging-293-e2e.test.js`) |
| --- | --- | --- | --- | --- |
| AC1 | R1 age | age filter: old, exactly 1h, younger, future mtime, symlink, file, retained name, no dot, bare prefix | old and young orphans: only the old one is counted | the planted 2 h orphan is counted |
| AC1 | R2 report | `staleStagingReport`: the count and age, no path separator or stamp; `null` when none | `staleStaging: { found, removed, minAgeMs }` on the result, absent when none | text line and `--json` field; output holds no source path, data path, orphan name, stamp, `backups/` or fixture value |
| AC1 | R3 remove under the lock | `sweepStaleStaging` removes only when asked, and leaves a symlink's target | removes only the old orphan while holding the lock (SQLite); SIGKILL, then the rerun waits out the lease, then the aged orphan is removed | the import removes the orphan and says so |
| AC1 | R4 concurrency | n/a | lock held: waits, then refuses `IMPORT_IN_PROGRESS` and leaves every orphan (SQLite and PostgreSQL advisory lock); a waiter proceeds once the holder releases | n/a (existing `cycle1-review` concurrent-import test still passes unchanged) |
| AC1 | R5 dry run | `remove: false` | dry run reports and removes nothing, with and without a database (and creates none) | the dry run reports `(removed 0)` and keeps the orphan |
| AC2 | R6 | n/a | every test above uses an orphan staging directory in a real temporary backup directory | n/a |

## Evidence

- `evidence/repro.sh` and `evidence/repro.log`: on `r24/plan` (`1c6fd50`), a SIGKILLed import leaves `.legacy-import-staging-*`. After aging it 2 h, an `imported` rerun and an `already_imported` rerun both keep it and say nothing.
- `evidence/red.log` (commit `test: red tests for #293`): 11 tests, 0 pass, 10 fail, 1 skipped (PostgreSQL without `VET_PG_TEST_URL`). Each fails on the missing helpers, the missing report or the missing lock.
- `evidence/green.log`: 12 of 12 pass, with PostgreSQL 16.
- `evidence/gates.log`: 118 of 118 across the new tests and the 15 existing test files of the touched modules, with PostgreSQL 16; the audit gate passes; `git diff --check` is clean.

## Changes to the tests after the red commit

- **Kill-then-rerun:** after the kill, a run with no wait (`lockWaitMs: 0`) now refuses while the killed import's SQLite lease is live, and a normal rerun waits for it to lapse. Red assumed no lock lifetime.
- **PostgreSQL held-lock test:** uses the fixture's `pg.env` without `VET_CLINIC_ID` (PostgreSQL config needs TLS when that is set). The source marker names the clinic, as in the #250 test.
- **New tests:** wait-then-refuse now asserts that it waited, and a new test covers a waiter proceeding once the holder releases.

## Analysis

- **Lock choice (clarify 2, 3):** the transaction lock is not held during retention, so the sweep is guarded by a named exclusive lock that every run of this command holds through retention and commit.
  - An immediate refusal broke `test/cycle1-review.test.js` and `test/legacy-retention-provenance-250-e2e.test.js`, which pin "re-running is safe".
  - A 6 s bounded wait (just past the 5 s SQLite lease) keeps both unchanged.
- **Other callers:** a direct `store.importLegacyJson` caller or an older build does not take the lock. The 1 h age is their guard.
- **Behaviour-digest inputs:** none changed.
