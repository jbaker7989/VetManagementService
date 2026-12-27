# Tasks: #196 Void or amend a saved prescription

## Phase 0: setup and specification
- [x] T1 Verify the base (`git rev-parse HEAD` = `397714a`). Read `AGENTS.md`, the constitution, the round-16 plan and `gh issue view 196`. Read the prescription, controlled-log, retention, roster, approval gate, server and visit UI code.
- [x] T2 `spec.md`: I1–I4 verbatim, AC1–AC4 refined, clarifications and checklist.
- [x] T3 `plan.md`: design, decisions D1–D6 and test design.
- [x] T4 Consistency analysis (below).

## Phase 1: tests first (red)
- [x] T5 [AC1–AC4] Unit tests in `test/prescription-corrections-unit.test.js`.
- [x] T6 [AC1–AC3] Integration tests in `test/prescription-corrections-integration.test.js` (SQLite, plus PostgreSQL with `VET_PG_TEST_URL`).
- [x] T7 [AC1–AC4] End-to-end tests in `test/prescription-corrections-e2e.test.js`. Supplementary browser test in `test/browser/prescription-corrections.browser.test.js`.
- [x] T8 Run them against the unchanged code. Save `evidence/red.log` and explain why each failure is the missing behavior.

## Phase 2: implementation
- [x] T9 [AC1, AC2, AC4] `lib/prescriptionHistory.js` (with its test-enforced copy at `public/prescriptionHistory.js`) and `lib/prescriptionCorrections.js`.
- [x] T10 [AC1, AC2, AC3] Store: `correctPrescription`, the `prescriptionCorrections` append and strip, and the controlled correction row. Roster: `listIn` and slot forwarding.
- [x] T11 [AC2] Retention: a dropped correction counts.
- [x] T12 [AC1, AC4] HTTP route. CSV correction and status columns.
- [x] T13 [AC4] Visit UI: badges, history and form. Readers: current medications in the Rx context and visit summary, and status in the model view.

## Phase 3: verification and convergence
- [x] T14 Green: the targeted tests with SQLite and with a throwaway PostgreSQL 16; the related suites (controlled substances, retention, prescriptions, revert, archive, Rx UI, specialists); full `npm test` with and without PostgreSQL; `git diff --check`. Save `evidence/green.log`.
- [x] T15 `converge.md`. Commit.

- [x] T16 Coordinator review 1: stable prescriber identity, with these regressions: rename, namesake with a new ID, duplicate names, relink, older entries needing evidence. Plus the bounded report status (`findControlledSubstances`). These tests were written before `correctionSignOff` and `findControlledSubstances` existed (red stage 1 and 2).
- [x] T17 Coordinator review 2: bounded, per-visit provenance (`listRecordRevisions`, paged). A forced recovery cannot remove a controlled correction. The ordinary-correction forced path is documented and tested. The lock was implemented before its tests. Red was shown afterwards by disabling the lock (`evidence/red.log`, stage 3).
- [x] T18 Regression found by the full suite: `test/agent-registry.test.js` copies only `lib/` into a temporary server. The shared module moved to `lib/`, with a byte-identical `public/` copy that the unit test enforces.

## AC-to-test map
Files: U = `test/prescription-corrections-unit.test.js`, I = `test/prescription-corrections-integration.test.js` (SQLite always, PostgreSQL with `VET_PG_TEST_URL` for the backend-neutral cases), E = `test/prescription-corrections-e2e.test.js`, B = `test/browser/prescription-corrections.browser.test.js` (supplementary, `QA_CHROME`), C = `test/storage-contract/authority.test.js` (extended).

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 role check, nonblank reason | U `a void needs a nonblank reason…`, `malformed requests are refused…` | I `a different vet, desk staff and a deactivated prescriber are refused…` | E (desk and other vet 403, machine refused, blank reason 400) |
| AC1.a revalidated sign-off by stable identity | U `only the original prescriber…`, `(review) a renamed original prescriber still signs; a same-name vet…`, `(review) an older entry needs attributable save evidence…`, `(review) save evidence comes from the change…`, `unreadable roster fails closed`, `local development…`, `(review) new prescription records carry the roster id…` | I `the database roster is re-read inside the commit transaction`, `(review) a namesake vet with a new roster id cannot sign…`, `(review) older entries sign off only from attributable save evidence` | E (the original prescriber signs) |
| AC1.b replacement through the prescription path | U `malformed requests…` (shape, prescriber, server fields, quantity pair) | I `an invalid replacement is refused by the prescription path…`, `an amendment appends a validated replacement…` | E (controlled amendment with DEA checks) |
| AC1.c idempotent retry | — | I `a retry returns the prior outcome; the same key with different input is a conflict` | E (`replayed: true`) |
| AC2 original kept and linked | U `states link the original to its replacement…`, `the target must exist…` | I `a void keeps the original, links the correction and commits revision and audit together` | E (states and links in `GET /api/visits`) |
| AC2.a one transaction, retention | U `a revert or restore that drops a correction record counts…` | I `retention (#53) refuses a revert…`, `(review) forced recovery can never undo a controlled correction…`, `(review) an ordinary correction follows the #53 forced path…` | — |
| AC2.b stale or superseded, parallel | U `the target must exist, match…` | I `parallel amendments leave exactly one current replacement; a stale target is refused` (SQLite and PostgreSQL) | E (409 on a second correction) |
| AC2.c rollback, compatibility | U `a correction whose target no longer matches…`, `legacy visits are all current` | I `a failed correction row rolls back…`, `other write paths cannot forge corrections, and pre-#196 visits read unchanged` | — |
| AC3 linked log correction, chain verifies | U `correction rows have a linked, parseable entry id…`, `the original row is the k-th matching…` | I `a controlled void appends a linked correction row…` (SQLite and PostgreSQL); C `findControlledSubstances` | E (`verifyControlledSubstanceLog` ok, 3 rows) |
| AC3.b atomic | — | I `a controlled amendment writes the replacement row and the correction row in one event`, `a failed correction row rolls back…` | E (`event_id` shared) |
| AC4 report and visit view | U `the CSV report carries correction, corrects_entry_id and status…`, `the page copy… is byte-identical` | I (status via `controlledSubstanceStatus`) | E (CSV status, correction row, history lines); B (badges, links, form payload) |
| AC4.b safe text, access | U `the Rx context… model view marks corrected entries` (no reason leaks) | — | E (no reason in audit; history is text); B (no injected markup) |
| AC4.c readers | U `the Rx context lists only current medications…` | I `pre-#196 visits read unchanged` | full `npm test` regressions (catalog flags, exports, retention, archive, Rx UI, specialists) |

## Consistency analysis (T4)
- Every I*n* refines to AC*n*. Every AC sub-item has at least one planned test at each relevant level: AC1 and AC2 at unit, integration and e2e; AC3 at unit, integration and e2e; AC4 at unit, e2e and browser.
- The plan's "PostgreSQL migration 008 if needed" is resolved as not needed (D1). Nothing else conflicts with #180 (007), #209 (import and bootstrap) or #245 (operational log sink). The store changes are one new section, plus a single-line strip in `mutate()` and the append in `applyVisit`.
- Terminology: an "entry" is a medication item. A "correction" is the void or amendment record. "State" is current, voided or superseded. The spec, plan and code use the same names.
- Risk: a forced removal (#53) shifts entry positions. A correction whose recorded `name` and `prescribedAt` no longer match the entry at its index is ignored when states are derived, and is shown as an orphan in the history (unit-tested).
