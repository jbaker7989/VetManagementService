# Converge for #295

| AC | Requirement | Unit (`test/legacy-retention-rename-cleanup-295-unit.test.js`) | Integration (`test/legacy-retention-rename-cleanup-295-integration.test.js`) | End to end (`test/legacy-retention-rename-cleanup-295-e2e.test.js`) |
| --- | --- | --- | --- | --- |
| AC1 | R1 phase-aware clean-up | EIO after the rename: original EIO propagates, no `legacy-import-*` or staging left, discovery empty; a retry keeps exactly one | two failing `migrateLegacyJson` attempts leave nothing; the clean retry keeps exactly the directory the ledger names | two failing `npm run migrate:legacy-json` runs (text and `--json`) leave nothing; the clean rerun keeps exactly one |
| AC1 | R1 before the rename (unchanged) | EIO on the staging sync and a failing rename (EXDEV): staging removed, error propagates | EIO on the staging sync commits nothing and leaves nothing | n/a |
| AC1 | R2 clean-up failure | `rm` of the renamed directory fails with EACCES: the original EIO propagates, `retentionCleanup` is `{ phase: "renamed", code: "EACCES" }`, no path in it or the message | n/a | n/a (output is the closed `failed (EIO)` line only, no path) |
| AC1 | R3 nothing commits | n/a | no records, no success `storage.migrate` event with records, the ledger names no directory; discovery finds no retained source | exit 1, `legacy-json import: failed (EIO)` / `{"outcome":"failed","code":"EIO"}`, no paths or fixture values |
| AC2 | R4 | the first unit test (`failDirectorySync("backup")`) | n/a | n/a |
| — | R5 #250/#293 unchanged | existing `legacy-retention-provenance-250-*` and `legacy-stale-staging-293-*` tests pass unchanged (gates.log) | same | same |

## Evidence

- `evidence/repro.sh`, `evidence/repro.log`: on `r25/plan` (`38a166c`) an EIO on the backup directory's fsync after the rename leaves one `legacy-import-*` per failing run (1, then 2), and the clean rerun keeps all three (3 retained change logs discovered). `evidence/repro-after-fix.log`: the same script on the fix leaves 0, 0, then 1.
- `evidence/red.log` (commit `test: red tests for #295`, `f8f6bd1`): 8 tests, 3 pass (the pre-rename guards), 5 fail on the leftover directory or the missing `retentionCleanup`.
- `evidence/green.log`: 8 of 8 pass.
- `evidence/gates.log`: 131 tests across 24 files, 127 pass, 0 fail, 4 skipped (PostgreSQL, `VET_PG_TEST_URL` unset); audit gate exit 0; `git diff --check` clean.

## Changes to the tests after the red commit

None. Before the red commit, two integration assertions were corrected: a fresh database already records an empty `migration_provenance` and an empty `storage.migrate` success event, so the tests check that the ledger names no directory and that no success event carries records (as #250's tests do).

## Findings not fixed

- **Low:** after the clean-up removes the renamed directory, the backup directory is not synced again. A host crash right then could bring the uncommitted `legacy-import-*` back. It needs a crash after an I/O fault. #293's sweep only covers hidden staging names, so such a directory would not be swept. A fix would sync again (best effort) or sweep unreferenced `legacy-import-*` directories under the import lock.
- **Low:** `retentionCleanup` is recorded on the error but is not printed by `migrate:legacy-json`. An operator whose clean-up also failed sees only `failed (EIO)` and is not told a directory may remain. A closed extra line (no path) would surface it.
