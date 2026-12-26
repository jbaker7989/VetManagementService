# Tasks: #179 HA-03

- [x] T1 Spec (with clarifications), plan, tasks (this folder).
- [x] T2 RED unit `test/ha03-scheduled-work-unit.test.js` (AC1, AC3, AC1-R).
- [x] T3 RED integration `test/ha03-scheduled-work-integration.test.js` + `test/helpers/ha03-tick-child.js` (SQLite in-process,
      SQLite 3 real processes, PostgreSQL isolated schema) (AC1, AC3).
- [x] T4 RED e2e `test/ha03-scheduled-work-e2e.test.js`: 3 real `server.js` on one PostgreSQL database (AC2, AC3).
- [x] T5 Save failing output to `evidence/red.log` (tests run against base 57f4870).
- [x] T6 Implement `lib/leases.js` decisions and `lib/scheduledWork.js`.
- [x] T7 Snapshot fence seam in `lib/backups.js` / `lib/store.js`.
- [x] T8 Wire `start()` in `server.js`; update the structural assertion in `test/durable-state-integration.test.js`.
- [x] T9 Review follow-up (AC1-R): `before` binding gate; `catalogRefreshJob` pointer sync before flags; unit tests.
- [x] T10 GREEN: targeted tests and `npm test` with and without PostgreSQL 16 → `evidence/green.log`; converge.md.

## Test map
| Level | Test | ACs |
|---|---|---|
| Unit | `ha03-scheduled-work-unit`: slot boundary/expiry decisions; stale owner; clinic-scoped names; 3 schedulers one effect per slot; paused holder fenced + takeover; DB error claims nothing, failed job keeps slot, stop(); binding fail-closed; catalog winner order | AC1, AC3, AC1-R |
| Integration | `ha03-scheduled-work-integration`: 3 stores on one SQLite file and one PostgreSQL schema — one owner per slot per job, independent names, durable fences, stale holder fenced at the snapshot write, failing connection claims nothing; 3 real processes on one SQLite file never share a slot | AC1, AC3 |
| End-to-end | `ha03-scheduled-work-e2e`: 3 real `server.js` on one PostgreSQL — scheduled snapshot events ≤ intervals + 1 (base: 15 over 5), outcomes == durable claims, SIGSTOP two (C takes over, stays ready), SIGCONT (stale returners fenced), SIGKILL C (A/B take over, stay ready), SIGTERM: 2 `shutdown` events, retention keeps 1 safety row and every scheduled row | AC2, AC3 |
