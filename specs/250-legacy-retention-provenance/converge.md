# Converge for #250

| AC | Requirement | Unit (`test/legacy-retention-provenance-250-unit.test.js`) | Integration (`test/legacy-retention-provenance-250-integration.test.js`) | End to end (`test/legacy-retention-provenance-250-e2e.test.js`) |
| --- | --- | --- | --- | --- |
| AC1 | R1, R2 | `[]` against `  []`: the copy is the validated bytes by size, SHA-256 and content; a read-back mismatch fails with `LEGACY_RETAIN_MISMATCH` and leaves nothing; no `legacy-import-*` directory is visible mid-retention | changed file between the read and the retention; failed retention (read-only backup directory, then a failed read-back) commits no records, binding or success event in SQLite and PostgreSQL | killed import then rerun: the ledger's hashes match the only retained directory, byte for byte with the source |
| AC2 | R2, R3, R4 | the same visibility test (nothing partial to reuse) | the retry after each failed retention, and after a SIGKILL mid-copy, imports once and retains one consistent directory that #21 discovery reads | the rerun after the kill imports once, a third run is `already_imported`, and stdout/stderr of the import and of a refused run carry no paths, clinic id or fixture values |
| AC3 | all | byte and hash equality | changed-file case and committed authority state | the normal `npm run migrate:legacy-json` command |

## Evidence

- `evidence/repro.log`: the issue's sequence no longer reproduces on `r21/plan`; a SIGKILL during retention leaves a partial `legacy-import-*` directory that `discoverRetainedHistorySources` reports.
- `evidence/red.log` (commit `test: red tests for #250`): 8 tests, 4 pass, 3 fail, 1 skipped (PostgreSQL without `VET_PG_TEST_URL`). The three failures are the proven defect at each level, each failing on the partial `legacy-import-*` directory. The passing four are regression coverage for behaviour #209 already fixed.
- `evidence/green.log`: 8 tests, 7 pass, 0 fail, 1 skipped (PostgreSQL), after the staged retention.
- `evidence/gates.log`: 65 of 65 across the new and existing legacy import tests with PostgreSQL 16, the audit gate and `git diff --check`.

## Analysis

- **Commit order (AC1):** retention completes before `authority.write`; a commit failure removes the directory and a post-commit failure keeps the one the ledger names (#209 tests, still green). Unchanged.
- **Other source paths:** `readLegacySource` delegates to `readLegacyStorage`, and the rotated `changes.1.jsonl` and `changes.jsonl` travel as validated buffers like the collections. The integration tests replace `changes.jsonl` and retain `changes.1.jsonl`.
- **Not fixed:** stale `.legacy-import-staging-*` directories after a kill are left for the operator (clarify 3); `LEGACY_INVALID` keeps the parser error, which can quote source text, as its private cause (clarify 5).
- **Behaviour-digest inputs:** none changed.
