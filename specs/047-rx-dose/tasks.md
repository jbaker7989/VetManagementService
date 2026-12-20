# Tasks and acceptance mapping

- [x] Read constitution, README, runbook, shared plan and issue; clarify/checklist/analyze.
- [x] AC1/3/5: write failing parser/rounding/property unit tests and real catalog fixtures.
- [x] AC2: write failing store integration tests for trusted timestamp and legacy behavior.
- [x] AC2/3: write failing HTTP upload/confirm -> stored weight -> calculation end-to-end test.
- [x] Implement grammar, calculation, tablet suggestions and timestamp protection.
- [x] AC6: document environment and public contracts.
- [x] Run full Node suite and replay eval; converge and record evidence.
- [x] Commit locally; report AC7 deferred to #45, ownership exceptions and residual limitations.

Converge: 23 new tests (18 unit/property, 4 integration, 1 HTTP end-to-end).
Full npm test: 404 passed, zero failed/skipped. Replay: 35 cases, capture 100%, safety 100%.
AC7 is explicitly deferred to #45; the coordinator must post the deferral comment on #47.
