# Tasks: #238 Clinic export reads the configured authority

- [x] T1 Read the constitution, the plan's #238 section, `gh issue view 238`, `scripts/export.js`, `lib/storage/select.js` and `lib/store.js`.
- [x] T2 `spec.md` (I1–I4 verbatim, AC1–AC4, clarifications) and `plan.md` (design, decisions D1–D4).
- [x] T3 Write the failing tests (below) and save `evidence/red.log`. Result: 15 tests, 4 pass, 11 fail; the unit file fails at import. PostgreSQL export wrote "SQLite patient".
- [x] T4 Implement `exportBackend` and the configured-authority path in `scripts/export.js`.
- [x] T5 Green: the targeted tests, the full `npm test` with and without PostgreSQL, `git diff --check`. Saved in `evidence/green.log`.
- [x] T6 `converge.md`.
- [x] T7 Follow-up (AC2): failure cleanup removes only the directories the export created. It records the missing ancestors of `--out` below the deepest existing one and removes them deepest first, only while empty. Test-first: the red run had 2 tests, both failing (the new parents were left behind).

## AC-to-test map
| AC | Level | File | Test |
| --- | --- | --- | --- |
| AC1, AC3, AC4 (backend choice) | Unit | `test/export-authority-unit.test.js` | `exportBackend selects SQLite by default and PostgreSQL only when configured` |
| AC2, AC3 | Unit | same | `exportBackend refuses unsafe or incomplete configurations with fixed, secret-free messages` |
| AC1 (one read, no SQLite access, audit in the selected authority) | Unit | same | `with PostgreSQL configured, export reads only that authority and never touches the SQLite file` |
| AC1, AC2 | Unit | same | `a fresh PostgreSQL volume with no SQLite file exports and creates no SQLite database` |
| AC2 (unready) | Unit | same | `an unready PostgreSQL authority refuses without files, SQLite access or credentials in the error` |
| AC2 (binding) | Unit | same | `a clinic binding that differs from VET_CLINIC_ID refuses before writing files or audit`; `an unbound authority is refused when a clinic is configured, and export never binds it` |
| AC3, AC2 (permissions) | Integration (SQLite) | `test/export-authority-integration.test.js` | `(SQLite, AC3): default`, `explicit VET_STORAGE=sqlite`, `production with explicit VET_STORAGE=sqlite and matching clinic` ×3 |
| AC2 | Integration (SQLite) | same | `a mismatched VET_CLINIC_ID refuses with no files and no audit event` |
| AC3 (D3) | Integration (SQLite) | same | `production with VET_STORAGE unset refuses before opening the SQLite file` |
| AC1 | Integration (PostgreSQL) | same | `export reads PostgreSQL, audits there, and leaves the historical SQLite file alone` |
| AC2 (audit-failure cleanup) | Integration (PostgreSQL) | same | `when the success audit cannot commit, no export files remain and nothing is audited` |
| AC2 (failure audit) | Integration (PostgreSQL) | same | `an unwritable --out leaves no files and audits a closed-reason failure in PostgreSQL` |
| AC2 (unready, no DDL) | Integration (PostgreSQL) | same | `an unmigrated database refuses without DDL, files or credentials in the error` |
| AC2 (nested `--out` cleanup) | Integration (SQLite) | `test/export-authority-integration.test.js` | `a nested --out under a fresh parent leaves no new directories when the audit write fails`; `a pre-existing parent with other files is untouched when a nested --out export fails` |
| AC2 (V-8: leftover `.clinic-id`) | Unit / Integration (SQLite, PostgreSQL) | `test/export-authority-unit.test.js`, `test/export-authority-integration.test.js` | `(AC2, V-8): a leftover .clinic-id marker is refused; export writes no binding and leaves the marker alone`; `(SQLite, AC2, V-8)` and `(PostgreSQL, AC2, V-8): a leftover .clinic-id marker is refused with no binding row and no meta change` |
| Test infrastructure (CI flake) | Integration (PostgreSQL) | `test/export-authority-integration.test.js` | `(PostgreSQL, fixture): a late connection error on an ended fixture pool's client is not uncaught` |
| AC1, AC4 | E2E | `test/export-authority-e2e.test.js` | `(fake PostgreSQL driver, AC1/AC4): npm run export with VET_STORAGE=postgres exports only the PostgreSQL patient and audits there` |
| AC1 | E2E | same | `(fake PostgreSQL driver, AC1): a fresh PostgreSQL volume with no SQLite file ...` |
| AC2 | E2E | same | `(real driver, AC2): an unreachable PostgreSQL refuses with exit 1, no files, no SQLite database and no credentials` |
| AC3 (D3) | E2E | same | `(SQLite, AC3 decision D3): production export needs VET_STORAGE explicitly; with VET_STORAGE=sqlite it exports SQLite` |
| AC1, AC4 | E2E (PostgreSQL 16) | same | `(PostgreSQL 16, AC1/AC4): npm run export reads the real PostgreSQL authority, not the conflicting SQLite file` |
| AC2, AC3 regression | existing | `test/no-json-copies.test.js` | the #137 export tests (permissions, audit cleanup, missing database), unchanged and passing |

Shared fixtures: `test/helpers/exportFixtures.js` (synthetic stores, SQLite fingerprints, a throwaway PostgreSQL database in the `vetscribe` schema).
- [x] T8 V-8 (validator): reproduced test-first (3 tests, all failing). A leftover `.clinic-id` marker now refuses before storage is opened (D2a).
- [x] T9 CI flake on PR #240: reproduced (stress 7/15 failed; deterministic fixture test red). Fixed the fixture teardown (wait for backends to leave; ended pools tolerate late errors). Stress 0/15 after the fix.
