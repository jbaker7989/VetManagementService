# Tasks and test evidence

- [x] Read constitution, round 7 plan and GitHub issue #55.
- [x] Clarify scope and analyze acceptance/test coverage in spec.md and plan.md.
- [x] Write and run failing unit tests for AC1/2/4.
- [x] Write and run failing integration tests for AC2/3/4.
- [x] Write and run failing server-startup end-to-end test for AC2.
- [x] Implement registry and migrate wiring (AC1–4).
- [x] Run focused and full regression/replay suites; record counts.
- [x] Converge and commit.

## Failing-first evidence

Before implementation: `node --test test/agent-registry.test.js` produced 3 tests, 0 pass, 3 fail. Each failed with `ERR_MODULE_NOT_FOUND: Cannot find module lib/agents/registry.js`, the missing story implementation. Full output is retained in evidence/red.log.

## Final verification

- Focused registry + unchanged session-isolation tests: 6 passed, 0 failed (evidence/focused.log).
- `npm test -- --test-concurrency=1`: 1019 tests, 1018 passed, 0 failed, 1 existing TODO (evidence/npm-test.log).
- `npm run test:eval -- --replay`: 36/36 cases, capture and safety 100%, tool checks passed (evidence/replay-clinical.log).
- `npm run test:eval -- --suite rx --replay`: 24/24 cases, all metrics passed (evidence/replay-rx.log).
- Timing recheck: both affected existing files passed unchanged, 15/15 (evidence/timing-recheck.log).
- `git diff --check`: clean.

Initial full-run isolation failures and a subsequent loaded run's unrelated process-timing failures are retained and explained in converge.md. No existing test, prompt or replay recording changed. Browser/archive suites are conditional on UI/storage changes; neither applies to this story.
