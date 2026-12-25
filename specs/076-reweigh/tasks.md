# Tasks and acceptance mapping

- [x] Read constitution, complete Round 7 plan, issue #76; clarify scope with coordinator.
- [x] Add and run failing tests before implementation; preserve output in evidence/red.log.
- [x] Implement AC1–AC4 in approved scope.
- [x] Run focused tests and every required regression suite.
- [x] Converge and create one local commit.

| Level | Coverage | Criteria |
|---|---|---|
| Unit | buildDiff retains same-weight marker and omits other unchanged fields; stale-button policy boundaries | AC3, AC4 |
| Integration | Real store legacy/changed/unchanged/null/omitted writes; HTTP validation, staff/local access, machine refusal, atomic audit and failure rollback | AC1, AC2 |
| End-to-end | Chrome Ask Rx confirms missing/stale weights without retyping and approval queue displays note | AC3, AC4 |

## Failing-first evidence

Before implementation, `node --test test/reweigh.test.js` produced 12 tests: 3 passed, 9 failed (`evidence/red.log`). The first failure reproduces the legacy same-value defect: "legacy same-value save needs a fresh server timestamp". The unchanged stale save also failed; the diff marker/helper and route/store method did not exist. Chrome `test/browser/reweigh.browser.test.js` produced 3 tests: 0 passed, 3 failed (`evidence/red-browser.log`), with no confirmation button or re-confirmation note. No product code had changed.

## Regression adjustments

Two existing `test/rx-dose.test.js` assertions encoded the reported bug (same-value writes preserve the old timestamp and legacy same-value writes remain undated). The first full run identified these exact two failures; they now assert server-owned save timestamps and a calculated legacy dose. Forged-date stripping, idempotent replay and omitted/null behavior remain asserted. The updated focused set passes 35/35.

The default-concurrency retry hit an existing 600 ms delivery-lease test: the early contender observed an expired lease and returned `delivered` instead of `in_progress`. No lease code or assertions changed. Full verification is rerun with Node test flags before the file list to actually bound concurrency to two.

## Final results

- Focused new and existing dose tests: 35 passed, 0 failed.
- Full test suite: 1,028 tests; 1,027 passed, 0 failed, 1 existing TODO, with `node --test --test-concurrency=2 test/*.test.js`.
- Clinical replay: 36/36, capture and safety 100%.
- Rx replay: 24/24, all metrics passed.
- Full Chrome browser suite: 36/36, run serially with Node flags before the file list.
- Archive: 16/16, Docker fixture cleaned up.
- `git diff --check`: passed.

Full command details, approved deviations and the default-concurrency/Chrome contention reruns are recorded in converge.md. There are 15 new automated tests: 2 unit, 10 integration and 3 browser end-to-end tests.
