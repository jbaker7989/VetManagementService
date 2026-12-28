# Tasks for #293

- [x] T1 Reproduce on `r24/plan`: a SIGKILLed import leaves `.legacy-import-staging-*`, and two later runs keep it and say nothing (`evidence/repro.sh`, `evidence/repro.log`).
- [x] T2 Write `spec.md`, `clarify.md` and `plan.md`.
- [x] T3 Red unit test, AC1: age filter, sweep, report message (`test/legacy-stale-staging-293-unit.test.js`).
- [x] T4 Red integration tests, AC1 and AC2: an old and a young orphan on SQLite; dry run; held lock; kill then rerun (`test/legacy-stale-staging-293-integration.test.js`).
- [x] T5 Red end-to-end test, AC1: the CLI with a planted orphan, text and JSON, no paths (`test/legacy-stale-staging-293-e2e.test.js`).
- [x] T6 Commit the red tests alone (`test: red tests for #293`) with `evidence/red.log`.
- [ ] T7 Implement the sweep helpers, the import lock and the report.
- [ ] T8 Update `docs/devops/storage-authority.md`.
- [ ] T9 Green run (`evidence/green.log`) and targeted gates (`evidence/gates.log`).
- [ ] T10 Converge (`converge.md`).
