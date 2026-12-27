# Tasks

- [x] T1 Read the constitution, the round 17 plan and issue #57 (including the 2026-12-25 backlog comment).
- [x] T2 spec.md (specify + clarify), checklist.md, plan.md (plan + analyze).
- [x] T3 Unit tests first (AC1, AC2, AC4, AC5) — `test/ma15-durable-triggers.test.js` "unit:".
- [x] T4 Integration tests first on SQLite and PostgreSQL 16 (AC1–AC5) — same file, "integration (<adapter>):".
- [x] T5 End-to-end tests first through HTTP and the background worker (AC1–AC5) — `test/ma15-durable-triggers-e2e.test.js`; Chromium check of the visit panel in `test/browser/ma15-visit-drafts.browser.test.js`.
- [x] T6 Run T3–T5 against the unmodified implementation; record red evidence (evidence/red.log).
- [x] T7 Implement `jobKey` and insert-if-absent in `commitChangeIn` (AC1).
- [x] T8 Implement proposal tagging, draft adoption and abandoned-attempt audit (AC2, AC4).
- [x] T9 Implement UI re-run/failed/skipped status and event tag on the review card (AC3–AC5).
- [x] T10 Focused tests green on SQLite and PostgreSQL; existing MA autonomy suites unchanged and green.
- [x] T11 Full `npm test` (SQLite and with `VET_PG_TEST_URL`) and browser suite; record results (see converge.md for load-related timing and launch failures).
- [x] T12 converge.md; commit.
