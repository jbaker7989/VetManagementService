# Converge: #76 Re-weigh refreshes weightRecordedAt

## Acceptance review

- AC1: Explicit positive weights always receive the server save timestamp, including legacy and stale same-value re-weighs. Real SQLite tests cover changed, unchanged, null and omitted weights. Legacy same-value saves now produce a calculated dose. Existing forged-date stripping and idempotency remain covered.
- AC2: The staff/local POST route accepts only `{ weightKg }`, refuses different or invalid values with 400 and missing patients with 404, and denies machine clients. `confirmPatientWeight` compares the current weight under the authority write lock and commits the timestamp, protected revision, `patient.weight_confirmed` event and idempotency row together. Tests verify exactly one success event, its matching revision, safe response fields, rollback and retries. No LLM or approval request runs.
- AC3: The approval diff retains unchanged positive weight with the note "weight re-confirmed" while other unchanged fields stay omitted. The approval-card helper renders the note with the existing escaping path. Unit and browser tests cover it.
- AC4: Ask Rx offers confirmation for positive weights with missing or stale dates, using the configured age limit returned in rx-context. The button submits the stored weight, prevents duplicate clicks, updates its context and visible server date, and allows the next consultation without proposing a correction. Browser tests cover both missing and stale dates, and the fresh-date case hides the action. Failures retain the action and show an error without claiming success.

## Approved deviations

Coordinator msg_fc265d5bf084 approved three limited extensions to the original file scope:

1. `lib/approvalGate.js` buildDiff retains unchanged positive weightKg with a re-confirmation note; all other unchanged-field behavior stays unchanged. The base diff otherwise discarded the value before the card could display it.
2. `lib/store.js` adds confirmPatientWeight and a commitChangeIn action override so comparison, mutation and the named audit event are atomic. Every transaction operation is awaited and no writes are nested.
3. `server.js` exposes the existing RX_WEIGHT_MAX_AGE_DAYS in rx-context so browser visibility uses the same policy as dose calculation.

The two pre-existing rx-dose tests that required the reported defect were updated to the accepted K1 behavior. All other edits remain within the story's files or new files. No prompts, environment variables, tablet rendering, registry wiring or clinic-binding paths changed.

## Verification

Failing-first evidence is preserved in `evidence/red.log` and `evidence/red-browser.log`: 12 unit/integration tests yielded 3 passed and 9 failed; the first failure reproduced the legacy same-value timestamp defect. All 3 browser tests failed before implementation because the action/note were absent.

Final results:

| Suite | Result | Evidence |
|---|---|---|
| Focused new tests plus existing dose tests | 35 passed, 0 failed | evidence/focused.log |
| Full npm test suite, bounded concurrency | 1,028 total; 1,027 passed, 0 failed, 1 existing TODO | evidence/npm-test-serial.log |
| Clinical eval replay | 36/36; capture and safety 100% | evidence/eval.log |
| Rx eval replay | 24/24; all metrics passed | evidence/rx-eval.log |
| Full Chrome browser suite, serial | 36/36 | evidence/browser-green.log |
| Archive | 16/16; Docker fixture removed | evidence/archive.log |

The initial npm test run found exactly two old assertions requiring the bug; those assertions now reflect K1. The default-concurrency retry had one existing timing failure: a 600 ms delivery lease expired before its early contender ran (`delivered` instead of `in_progress`). No lease code or assertion changed. The complete suite passed with `node --test --test-concurrency=2 test/*.test.js`, placing Node flags before the file list so the concurrency limit actually applies.

The first browser rerun hit Chrome teardown/watchdog timeouts under contention, including output that already contained the success markers. The new test fixture disables extensions/background networking and removes remote font links. The full browser suite then passed using `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node --test --test-concurrency=1 test/browser/*.browser.test.js`. An earlier `npm run test:browser` run also passed all 3 new tests but had 5 existing Chrome process failures; its evidence is retained. No product assertions were relaxed and no eval was re-recorded.

## Changed files

- Product: lib/store.js, lib/approvalGate.js, lib/httpAudit.js, server.js, public/rx.js (form only), public/app.js (approval-card note only).
- Tests: test/reweigh.test.js, test/browser/reweigh.browser.test.js, test/rx-dose.test.js.
- Spec Kit: this folder's spec.md, plan.md, tasks.md, converge.md and evidence logs.

## Completion

All acceptance criteria and required regression gates pass. No implementation work remains; coordinator review and integration are next. No push, PR or GitHub issue change was made.
