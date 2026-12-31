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

## Follow-up: #256 proposal boundary, #257 attempt audit, #258 re-run during backoff

- [x] F1 Read bugs #256, #257, #258 and the coordinator's follow-up brief; refine spec (AC2.d, AC2.e, AC3.a, AC4.a) and plan.
- [x] F2 Unit tests first: `attemptRequestId`, `releasedPatch`/claim (#257), `rerunPatch` (#258) — `test/ma15-recovery.test.js`.
- [x] F3 Integration tests first, SQLite and PostgreSQL 16 — `test/ma15-recovery.test.js`: crash before the proposal event and before its write-back (#256); abandoned-attempt audit failure, failed-attempt audit failure and a lost acknowledgement (#257); re-run during backoff and deferral (#258); stored draft kept across a switch-off (#58).
- [x] F4 End-to-end tests first through HTTP and the server's background worker — `test/ma15-durable-triggers-e2e.test.js`: #256 replica crash recovered by the server worker; #257 audit outage holds one job while an unrelated job drafts; #258 re-run during backoff, duplicate clicks and switched-off refusal.
- [x] F5 Red: all 19 new tests fail against 3d5faf9 in a temporary worktree, 19 existing pass (evidence/red-followup.log).
- [x] F6 Implement `recoverDraft`, fail-closed attempt audits, adopt-before-switch, `rerunPatch`.
- [x] F7 Focused green on both adapters; full `npm test` SQLite and PostgreSQL (evidence/followup/).
- [x] F8 Update converge.md; commit.
