# Converge: #88 bulk upload shows field changes and re-plans at confirm

**Branch:** `r11/88-bulk-upload-diff` (from `origin/main` 16d0db9) · **Plan:** `plan-dev-round-11.md` (r11/plan 90b8477), section #88.

## Acceptance criteria → tests

| AC | What | Unit (`test/bulk-upload-diff-unit.test.js`) | Integration (`test/bulk-upload-diff-integration.test.js`, SQLite + PostgreSQL 16) | End-to-end (`test/bulk-upload-diff-e2e.test.js`, HTTP via `server.js`) | Browser (`test/browser/bulk-upload-diff.browser.test.js`) |
|---|---|---|---|---|---|
| AC1 | `buildDiff` before/after per row; `isActive`, `deathDate`, `weightKg`, `owner.phone/email/address` flagged high-risk on updates; formula-like values marked | "an update row previews a buildDiff…", "a re-confirmed weight and a new patient's fields…", "a value that starts like a spreadsheet formula…" | n/a | "the deceased flag previews as high-risk…", "a weight change without the tick…" (values absent from audit events and the log) | diff tables, `⚠ high risk` rows, formula note, escaped values (no `<img>`/`<a>`) |
| AC2 | Unticked high-risk row skipped (field names only); ticked saves; deceased, create-as-deceased, revive and death-date changes always refused | "marking deceased shows isActive as high-risk and is refused…", "an unticked high-risk row is skipped…" | "an update racing confirm…" (ticked row still rejected once its diff changed) | "the deceased flag previews as high-risk, the row is refused…", "a weight change without the tick is skipped; with the tick it saves…" | tick box only on high-risk rows; confirm sends `checkedRows: [1]`; skipped row listed |
| AC3 | Confirm re-plans every row against current data; saves only changes staff saw; create→update or rejection, never a duplicate; in-file duplicates all rejected, naming rows | "confirm re-plans…", "an update is written with the re-planned record version…", "a create whose patient now exists…", "an in-transaction conflict re-plans…", "two or more rows for the same patient…", "patientMatches is the findPatient rule" | "baseVersion.match refuses a matching create in the transaction; without it creates are unchanged", "a patient created between preview and confirm becomes an update", "a create racing confirm's own re-plan is caught in the write transaction", "two confirms of the same new patient at once, from two stores, create it once", "an update racing confirm is re-planned and rejected" | "a patient created between preview and confirm is updated, never duplicated", "a row whose patient changed since preview is rejected…", "duplicate rows for one patient in a file are both rejected…" | n/a |
| AC4 | The tests above | 11 tests | 5 scenarios × 2 adapters = 10 | 5 tests | 1 test |

**Spot check:** with the in-transaction `match` line in `lib/store.js` disabled, 6 integration tests fail (3 per adapter, including the concurrent two-store confirm). Re-enabled, all 10 pass. Run 3 times in a row on PostgreSQL 16, all green.

## Decisions
- **AC2, the safer reading (plan):** a deceased-status change is always refused in a bulk upload, never accepted with a tick. Reviving, creating a patient as deceased (`isActive: false` or a `deathDate`), and changing `deathDate` alone are refused the same way, with "Mark a patient deceased from the patient's record". A refused row still shows its diff, so staff see why. A patient without `isActive` counts as active, as the store does.
- **High-risk applies to updates only.** A new patient has no "before" to overwrite, so it needs no tick. If a create turns into an update at confirm, the high-risk check runs on the re-planned diff, so a high-risk field then needs its tick (otherwise the row is skipped). A weight re-confirmed at the same value is shown with its note but isn't high-risk.
- **"Matches what staff confirmed"** means every change the row would make now (same field, before and after) was in the preview diff. A subset is allowed: a change that someone else already made is not repeated, and nothing new is saved. A create whose patient now exists therefore saves only if it would overwrite nothing staff saw as empty, which in practice means an identical concurrent upload. Otherwise the row is rejected as "changed since preview".
- **In-file duplicates:** rows resolving to the same existing patient, or new rows with the same lower-cased pet + owner name (no owner counts as one value), are all rejected, naming every row.
- **A pending plan saved before this change** (no `changes`) showed staff no diff, so its rows are rejected as changed since preview, and staff upload again.
- **Server-owned fields** (`weightRecordedAt`) are stripped before the re-plan diff, as the store strips them on write (`test/rx-dose.test.js`).
- **Values never in logs or audit metadata:** the preview's audit metadata keeps its counts. The confirm log line keeps the action, patient id and row. Skipped rows list field names only. The disclosure audit now also lists the existing patients of refused rows whose diff is shown (`matchedPatientIds`).
- **Formula-like values** (starting `=`, `+`, `-` or `@`, including the full-width forms, as `csvCell` in `lib/auditHistory.js`) carry the note "looks like a spreadsheet formula" on the preview change. The value is saved exactly as uploaded.

## CSV export check (coordinator request, msg_fad23fec4312)
- `npm run export` (`scripts/export.js`) writes JSON only: it refuses anything but `--format json`. A formula-like patient value is exported as a JSON string, so no spreadsheet evaluates it on open.
- The app's CSV exports are the audit history (`lib/auditHistory.js`) and the controlled-substance log (`lib/controlledSubstances.js`). Both quote every cell, and both prefix a formula start with `'` through `csvCell`. Neither carries patient field values: audit metadata is value-free.
- **Finding:** none. Export neutralises formulas wherever it writes CSV. If a patient CSV export is added later, it must use `csvCell`.

## Files outside the item list
- `lib/store.js`, approved by the coordinator (msg_6c1be05eb243). Changes:
  - `patientMatches`, the existing `findPatient` predicate extracted and shared (`findPatient` now calls it);
  - `trustedBaseVersion` accepts `match: { name, ownerName }` on a patient create only, as two non-empty strings, or refuses it as "Invalid baseVersion";
  - `commitChangeIn` throws the existing value-free `ProposalConflictError` inside the write transaction when `match` is set and a current patient matches.

  No new transaction operation, no adapter or migration change. Without `match`, creates are unchanged (integration test).
- `test/redteam.test.js`, approved by the coordinator (msg_fad23fec4312). Only the structured-upload "no external URL" assertion changed. A URL may now appear only as a plain string value inside the preview's `changes`. It must be absent from every other event, from logs and from audit events, and no model session may start. Shown values carry no markdown, link or image syntax. The formula row must carry the formula note. Free-text uploads keep the full no-URL check.
- Existing tests updated for the new plan shape (the plan's "tests" scope): `test/intake.test.js` (preview shape; AUD-016 builds its plan with `planIntake` and its fake stores answer `findPatient`) and `test/extra-label-e2e.test.js` (builds its upload plan with `planIntake`).

## Results

| Command | Result |
|---|---|
| RED (`evidence/red.log`) | 21 tests: 1 pass (`patientMatches`, a pure extraction), **19 fail**, 1 skipped (PostgreSQL not set). An earlier run before the interface names existed failed all four files at import. After RED, two fixtures of mine were corrected (unit and browser rows that hit the same patient by mistake); the browser fixture's harness also waits for `app.js` before picking the file. |
| `npm test -- --test-concurrency=2` with `VET_PG_TEST_URL` (throwaway `postgres:16` `vet-pg-r11-88` on 127.0.0.1, generated password, container removed) | **1474 / 1474 pass**, 0 fail, 0 skipped (`evidence/green-npm-test-pg.log`) |
| Earlier full runs at default concurrency on a loaded host (5 workers in parallel) | 1468/1473, then 1450/1459 with 6 cancelled: timeouts in unrelated files (archiver lock trial, eval CLI e2e, HA-02 PostgreSQL e2e). All passed in the concurrency-2 run above |
| `npm run test:eval -- --replay` | PASS: 36 cases, capture 100%, safety 100% (`evidence/green-eval.log`) |
| `npm run test:eval -- --suite rx --replay` | PASS: Rx 24 cases, all counts full (`evidence/green-eval.log`) |
| `npm run test:browser -- --test-concurrency=2` (`QA_CHROME` = Google Chrome) | **54 / 54 pass** (`evidence/green-browser.log`). An earlier default-concurrency run had 53/54: the existing Ask Rx "controlled option" test hit its 22 s Chrome limit under load |

`test:docker` applies only to #214 and #208.
