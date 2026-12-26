# Tasks: #234

- [x] T1 Read AGENTS.md, constitution, round-13 plan and live issue #234; confirm the root cause in `pg-pool` (idle-only listener) and `pg` client (`_handleErrorEvent` emits without an active query).
- [x] T2 (unit, AC1/AC2) Write `test/pg-connection-loss-unit.test.js`; run on base: 9 of 11 fail (`evidence/red-unit-integration.txt`).
- [x] T3 (integration, AC1-AC3) Write `test/pg-connection-loss-integration.test.js`; run on base against PostgreSQL 16: 4 of 4 fail with uncaught 25P03/57P01 (`evidence/red-unit-integration.txt`).
- [x] T4 (e2e, AC1/AC3) Write `test/helpers/pg-pause-hooks.js` and `test/pg-connection-loss-e2e.test.js`; run on base: server.js exits 1 on 25P03 and on 57P01 (`evidence/red-e2e.txt`).
- [x] T5 Implement `checkout()` lease, connection-class SQLSTATE mapping, lease use in `verify`/`attempt`/`acquireLock`, owned-pool idle listener.
- [x] T6 (unit + integration, AC4) Coordinator follow-up: add paused-callback and paused-beforeCommit barrier tests and prompt-rejection integration assertions; confirm red with the loss race disabled (`evidence/red-followup-queue.txt`); implement `unlessLost` race, immediate handle invalidation and abandoned-scope rejection.
- [x] T7 Green: the three new files with and without PostgreSQL (`evidence/green.txt`).
- [x] T8 Regression: every test file that uses PostgreSQL, the adapter or `acquireLock`, run serially with PostgreSQL (`evidence/green.txt`).
- [x] T9 Checklist, analyze, converge; `git diff --check`; local commit.
