# #237 Tasks

- [x] T1 Reproduce on `r21/plan` (`evidence/repro.log`).
- [x] T2 Spec, clarify, plan, tasks.
- [ ] T3 Red: unit tests (AC1, AC2, AC3) in `test/metrics-overlap-unit.test.js`.
- [ ] T4 Red: integration tests (AC1, AC2, AC3) in `test/metrics-overlap-integration.test.js` (SQLite; PostgreSQL when `VET_PG_TEST_URL` is set).
- [ ] T5 Red: end-to-end test (AC1, AC3) in `test/metrics-overlap-e2e.test.js` with `test/helpers/held-read-hooks.js` and `test/helpers/held-read-store.js`.
- [ ] T6 Commit the red tests alone (`test: red tests for #237`) with `evidence/red.log`.
- [ ] T7 Implement the shared wait in `lib/metrics.js` `measure()`; update its comment.
- [ ] T8 Green run (`evidence/green.log`).
- [ ] T9 Targeted gates: the new tests, the existing metrics test files, PostgreSQL 16 for the integration file, `node scripts/audit-gate.js`, `git diff --check r21/plan...HEAD` (`evidence/gates.log`).
- [ ] T10 `converge.md`.
