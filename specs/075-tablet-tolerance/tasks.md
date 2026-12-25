# Tasks
- [x] Read constitution, complete plan and issue.
- [x] Add and run failing-first tests.
- [x] Implement AC1–AC4 and document policy.
- [x] Run all required suites and converge.
- [x] Make one local commit with co-author trailer.

| Level | Coverage | Criteria |
|---|---|---|
| Unit | nearest over/under, scored half, exact tolerance boundaries, configuration, closed refusals, range and maximum safety | AC1–AC3, AC5 |
| Integration | real catalog four issue probes through attachDoses | AC1, AC5 |
| End-to-end | consultation HTTP result and Chrome card delivered mg, signed difference and reasons | AC3–AC4 |

## Failing-first evidence
Before implementation, `node --test test/tablet-tolerance.test.js` failed 5/5 tests (evidence/red.log): the first defect reproduction returned undefined instead of the expected 11 mg, the tolerance export was absent, and the real-catalog attachment returned null. HTTP and Chrome failing-first runs are recorded separately in evidence/red-http.log and evidence/red-browser.log. Two handwritten fixture expectations were corrected after inspecting catalog strengths: carprofen's nearest permitted count delivers 125 mg, and an equal-distance tie prefers one 11 mg tablet to three 3 mg tablets.


A further failing-first test (`evidence/red-narrow-range.log`, 1/1 failed) exposed a narrow labelled range whose rounded bounds were equal; the implementation now carries `isRange` through the UI contract to prevent tolerance on that range.

## Initial implementation results
- `npm test -- --test-concurrency=2`: 1,023 tests, 1,022 passed, 0 failed, 1 existing TODO (`evidence/npm-test.log`). Eight new tests cover all three levels.
- `npm run test:eval -- --replay`: 36/36, capture and safety 100% (`evidence/eval.log`).
- `npm run test:eval -- --suite rx --replay`: 24/24; every metric passed (`evidence/eval-rx.log`).
- `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser -- --test-concurrency=1`: 34/34 (`evidence/browser-retry.log`).
- Latest focused arithmetic/config/catalog coverage: 6/6 (`evidence/tablet-green.log`); the earlier calculator/HTTP regression set passed 43/43 (`evidence/focused.log`).
- `git diff --check` for non-environment files: passed. The environment example was appended without being read.
- Archive not applicable: no storage changes. No eval recordings or prompt text changed.

## Host contention
The first full serial browser run passed 31/34, with three existing browser scenarios reporting Chrome teardown failures; stdout included passing DOM markers. The initial focused new-test rerun also produced its passing marker before Chrome's teardown watchdog expired. Host load exceeded 100 during these attempts. The complete serial suite passed on retry with no test or implementation changes. Raw failed and successful run logs are retained.


## Review correction tasks (total labelled maximums)
- [x] Write failing unit/integration tests and browser test before changing implementation (AC2–AC4).
- [x] Distinguish total caps from per-weight clauses; enforce caps during candidate selection.
- [x] Add labeled-maximum to UI contract, card and documentation.
- [x] Run npm test, both replays and affected Chrome coverage; commit the correction.

New unit coverage: per-weight up-to wording, inclusive total caps, cap-adjusted counts, above-cap refusal, exact decimal and multiple caps, and precise non-cap refusal reasons (AC2–AC3). New integration coverage: catalog-to-attachDoses range and cap results (AC2–AC3). New end-to-end coverage: Ask Rx browser displays labeled-maximum instead of a tolerance or strength failure (AC4).


Review failing-first evidence: `node --test test/tablet-labeled-maximum.test.js` failed all four new tests before implementation (`evidence/review-red.log`), beginning with per-weight "up to" range delivery returning undefined instead of 20 mg. The new Chrome test also failed before the card accepted the reason (`evidence/review-red-browser.log`, 0/1 passed). After implementation the focused arithmetic/catalog suites pass 33/33 (`evidence/review-focused.log`).


Review replays: clinical 36/36 with 100% capture/safety (`evidence/review-eval.log`), Rx 24/24 with all metrics passing (`evidence/review-eval-rx.log`). Complete serial Chrome suite: 35/35 (`evidence/review-browser.log`).

The first full review npm run at concurrency 2 had 1,024 passed, 2 failed and 1 existing TODO (1,027 total). The failures were existing timing tests: the 600 ms delivery lease expired before an early contender checked it (`delivered` instead of `in_progress`), and a stale-lock concurrency trial observed two sequential successful archivers during a 300 ms ownership window. Both passed unchanged on focused serial rerun, 2/2 (`evidence/review-timing-recheck.log`). The complete concurrency-1 retry passed: 1,026 passed, 0 failed, 1 existing TODO out of 1,027 (`evidence/review-npm-test-retry.log`). No product behavior, assertions or timeouts were changed to address these timing failures.


Review completion: all required suites are green; `git diff --check` passes. No storage changes require archive validation. The correction is committed separately with the requested co-author trailer; no push, PR, issue, environment-file or agent-wiring changes were made.
