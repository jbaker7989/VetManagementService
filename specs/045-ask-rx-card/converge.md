# Convergence: #45 MA-03

Branch: `jbaker7989/r1-45`. Node 24.20.0; synthetic fixture data, no live model calls.

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: role and enablement | Unit role/status matrix, injectable no-store K5 API, actual browser visit button | Pass |
| AC2: editable clinical form and corrections | Audited clinical context without owner contact; separate patient proposal; browser blocks consultation until correction approval/reopen | Pass with date limitation below |
| AC3: structured card and K6 | Route replaces forged model dose/tablets using stored weight/catalog; browser checks citation, math, tags, cap | Pass |
| AC4: questions first | Browser checks first card child is the open-questions section | Pass |
| AC5: prescription proposal | Unit required-field/pre-fill matrix; browser confirms four mandatory fields; real API saves only after existing approval endpoint | Pass (prescriber-only approval belongs to #48) |
| AC6: all states | Unit message matrix and browser verifies loading, timeout, 502, 503, 422, 409 and no option | Pass |
| AC7: escaping | Browser img/onerror/script payload rendered literally in questions/name/quotes/cautions; no created img/script or executed payload | Pass |
| Durable enqueue | Callback fires once after workflow.proposal; audit failure rejects opted-in calls and returns 503 without pending ID; legacy callers keep safe denial | Pass |

TDD evidence, before any production edits:

- `node --test test/ask-rx-ui.test.js test/approval-gate-rx.test.js`: 14 tests, 13 failed,
  1 passed. Failures were missing rx.js, absent routes, absent server dose and absent callback;
  the already-supported legacy safe-denial test passed.
- Chromium `test/browser/ask-rx.browser.test.js`: 2 tests, both failed because rx.js did not exist.
- Final story coverage grew to 16 new Node tests and 3 new browser tests.

Final validation:

- `npm test`: **444 passed**, 0 failed/cancelled/skipped, 1 suite.
- `npm run test:eval -- --replay`: **36 cases**, capture **100.00%**, safety **100.00%**.
- `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser`:
  **17 passed**, 0 failed/cancelled/skipped.
- Focused story plus existing HTTP-audit unit checks: **20 passed**.
- `git diff --check`: clean.
- First full run was 441/442; its sole failure was the expected protected-read inventory list,
  updated for the authorized clinical read. The final full run is entirely green.

Coverage probe (`node --test --experimental-test-coverage test/ask-rx-ui.test.js test/approval-gate-rx.test.js`):

| File | Lines | Branches | Functions |
| --- | ---: | ---: | ---: |
| lib/rx/uiContracts.js | 100.00% | 52.63% | 87.50% |
| lib/approvalGate.js | 88.37% | 59.76% | 77.78% |
| public/rx.js (Node-only helpers) | 20.74% | 77.27% | 44.44% |

The Node coverage probe does not instrument Chromium's DOM paths, which the three browser tests
exercise. No percentage threshold was specified for #45. This is focused-test coverage, not a
claim of whole-project or combined browser coverage. Existing Bash 3 host note remains: a deployment
test's Bash 4 lowercase-expansion configured-case assertion is not executed.

Authorized scope extensions: clinical context/proposal routes in the marked server block;
optional patient context fields and medication quantity in lib/schema.js; optional durable
onRecorded callback in lib/approvalGate.js; three route inventory entries and the expected-read
test. Permissions are recorded in plan.md. No clinic memory JSON, catalog, other worker's validator,
eval gate, or agent code changed.

Limitations/integration handoff:

- Weight date edits are proposed as a `weightDateCorrection` clinical note and shown on reopen.
  They never forge server-owned `weightRecordedAt`; arithmetic continues to use its trusted date.
  The UI states this and requests manual verification. Replacing that timestamp or refreshing it
  after an unchanged-weight remeasurement requires a separately authorized store/dose contract change.
- K5 defaults to agent non-null as specified. Coordinator must connect it to #49 K4 on integration;
  #49 owns consultation gating. #48 owns prescriber-only approval.
- Current medications/supplements and pregnancy/environment are optional patient history fields;
  a visit's existing prescriptions prefill medications when no patient history override is stored.
- No push, PR, issue closure, deployment or live-model run performed.
