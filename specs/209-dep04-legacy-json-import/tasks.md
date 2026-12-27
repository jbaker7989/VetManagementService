# Tasks: DEP-04, one-time legacy JSON import (#209)

## Phase 0: setup
- [x] T0 Verify base `397714a9` (`git rev-parse HEAD`), read AGENTS.md, constitution, plan round 16, live issue.
- [x] T1 Confirm `agent-home/memory/patients.json` and `visits.json` are untracked and ignored (AC2): `git ls-files`
  returns nothing (stopped tracking in `6509bed`). Contents not read.

## Phase 1: failing tests first (AC1, AC2)
- [x] T2 Unit `test/legacy-json-import-unit.test.js`: decision matrix, source reader validation, value-free report (AC1).
- [x] T3 Integration `test/legacy-json-import-integration.test.js`: real SQLite authority; import once with retained
  copy, ledger and audit; rerun; refusals write nothing; commit failure cleans up and retry succeeds; store startup
  ignores legacy files and marker (reported defect reproduction); PostgreSQL variant gated on `VET_PG_TEST_URL` (AC1).
- [x] T4 End-to-end `test/legacy-json-import-e2e.test.js`: real `server.js` and MCP stdio startup on an existing
  authority with legacy fixtures and marker present; `npm run migrate:legacy-json` then server restart and HTTP record
  assertions; exit codes and output safety; tracked files and fixtures (AC1, AC2).
- [x] T5 Run T2–T4 before implementing; save `evidence/red.log` with counts and why each failure proves the gap.

## Phase 2: implementation (AC1)
- [x] T6 `lib/legacyJsonImport.js`: `decideLegacyImport`, `LegacyImportRefusal`, `legacyImportReport`.
- [x] T7 `lib/storage/legacyImport.js`: `readLegacySource(sourceDir)` with strict marker read.
- [x] T8 `lib/store.js` (startup/import section): no-read `loadLegacy`; meta-only `getClinicBinding`/`bindClinic`;
  `importLegacyJson` with in-transaction re-decision, binding, ledger, audit, retained-copy cleanup.
- [x] T9 `scripts/migrate-legacy-json.js` and `package.json` script `migrate:legacy-json`.

## Phase 3: fixtures and existing tests (AC2)
- [x] T10 `test/fixtures/legacy-json/` synthetic inputs; `test/helpers/legacyJson.js` `importLegacyFixture`.
- [x] T11 Move tests that relied on bootstrap seeding or marker migration to explicit import setup; convert the #15
  cutover tests in `test/storage-authority.test.js` (and similar) to the CLI/store import.

## Phase 4: docs (AC1, AC2)
- [x] T12 README, `docs/devops/storage-authority.md`, production runbook, `deprecations.md` row 4, SKILL.md,
  `.gitignore` note, `scripts/export.js` marker comment, `scripts/legacy-history-import.js` repair text.

## Phase 5: verification
- [x] T13 Green: new tests, related suites, full `npm test`; `node scripts/audit-gate.js`; `git diff --check`.
  Save `evidence/green.log`.
- [x] T14 Mutation check: restore the file-reading `loadLegacy` → integration/e2e startup tests fail.
- [x] T15 `converge.md`: AC → evidence, decisions, outstanding gates.

## Phase 6: coordinator status follow-ups (AC1)
- [x] T16 Provenance edge case (msg_bcf80282a862): retain the validated bytes, verify size and hash. Unit and
  integration tests red first (`evidence/red.log`).
- [x] T17 Review (msg_18388b66f10c): keep a committed copy after a post-commit failure; exclusive per-attempt
  retained directories with own-directory cleanup; dry run never creates a SQLite target. Red first
  (`evidence/red-review.log`).

## AC → test mapping
| AC | Unit | Integration | End-to-end |
|---|---|---|---|
| AC1 | T2 | T3 | T4 |
| AC2 | — | T3 (fixtures in `test/fixtures`) | T4 (tracked-file check, fixture-driven CLI run) |
