# Convergence #78

## Review correction: normalized bulk-intake keys

The review of 0974bde found that checking raw keys permitted fields that intake
would normalize into sensitive names. The filter now uses intake's existing
exported sanitize helper for each key before comparing its dotted root segment,
and recursively inspects raw nested objects and arrays. String values containing
sensitive names remain ordinary data. The only change in lib/intake.js is the
authorized export; its sanitizer and normalization behavior are unchanged.

TDD: added 12 regressions (one unit, one real parsed-intake/SQLite integration,
ten real stdio MCP end-to-end tests) before implementation. The red run had
8 failures and 4 passes: every JSON variant bypassed the filter, as did the CSV
deathDate key with a control character; CSV already trimmed the other four keys.
The cases cover leading/trailing spaces, a control character, a trailing tab,
and a dotted root, in both formats. Nested objects/arrays and ordinary owner
fields are covered by the unit test. End-to-end assertions verify the staff
proposal message, unchanged patient activity and absence of patient-update events.

Final review-fix validation supersedes the earlier final counts below:

| Suite | Result |
| --- | --- |
| Focused MCP approval | 28/28 passed, 0 failed/cancelled/skipped |
| npm test | 596/596 passed, 1 suite, 0 failed/cancelled/skipped, 36.93 s |
| npm run test:eval -- --replay | 36/36 passed, capture 100%, safety 100% |
| npm run test:eval -- --suite rx --replay | 23/23 passed, every Rx metric 100% |
| QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser | 21/21 passed, 0 failed/cancelled/skipped, 8.80 s |
| git diff --check | clean |

Reports: eval/reports/2026-12-23T02-10-44-263Z.json and
eval/reports/rx-77340ec9-6771-4b39-b946-f2f0b2227a90.json (ignored artifacts).
This review changes only lib/intake.js (export), lib/integrationProposals.js,
test/mcp-approval.test.js and the existing story artifacts. The original commit
is amended on the same branch, preserving its coauthor trailer; no push or PR.
No implementation or owner action remains for the correction.

Implemented round 3 section 1 / K4. Scoped upserts never call the store directly:
the stdio client uses the existing web machine bearer credential and polls its
creator-only HTTP proposal outcome. The web process owns the sole approval gate.
Machine-owned sessions expose pending proposals through listForStaff with source
integration. No approvalGate.js change was needed: its durable onRecorded hook
already supports nonblocking submission. Existing prescriber and DEA checks run
unchanged on the gate/store path.

Acceptance coverage in test/mcp-approval.test.js: 16 new tests, comprising five
unit, four real HTTP/SQLite integration and seven SDK stdio end-to-end cases.
They cover permission parsing/denial evidence, sensitive intake filtering with
original row numbers, bounded polling and all final statuses, outcome retention,
pending medication changes, approve/reject/expire, creator isolation, schema and
machine-only enforcement, API-unreachable refusal, local opt-in/warning, and
real MCP → bearer HTTP → OIDC prescribing vet decision → SQLite. Outcome GET
tests verify the durable disclosure actor and exact returned record scope.

## Decisions and authorized scope

- Web propose permission is opt-in in VET_API_CLIENTS; the MCP host defaults to
  read/upload/propose and validates overrides. The two permission sets are
  independent: the bearer client must explicitly receive propose.
- Reuse a server-issued session per integration so the existing pending cap
  applies; refresh it while pending with an unref'd timer cleared on settlement.
  Cache at most 1,000 outcomes, retaining terminal outcomes ten minutes after
  settlement; prune on access. No background pruning timer or durable second queue.
- Poll with 100 ms initial backoff capped at two seconds and a five-minute plus
  ten-second deadline. Individual HTTP calls have bounded timeouts and refuse
  redirects. Failures never fall back to direct writes. Patient outcomes are
  redacted; tokens and response bodies never appear in transport error messages.
- Cancellation/save failures map to failed. A transport timeout can leave a
  still-reviewable proposal; docs instruct staff to check the queue before retry.
  Restart loses the in-process outcome lookup; an unapproved write never applies.
- Scoped structured intake skips every row supplying isActive/deathDate/
  medications/costs, including explicit values that may match existing records.
  Unscoped upserts require development-only VET_MCP_DIRECT_WRITES=true.
- Coordinator msg_0fafcf8bd714 authorized only adding propose to requestGuard's
  scope list and documenting it in .env.example. msg_0debd74575d0 authorized the
  legacy agent-workflow-e2e expectation update, retaining read/bulk audit coverage
  and asserting the unreachable API creates no patient.
- msg_f53ea6ce8fbc clarified that permission_denied is the intended existing
  audit reason; lib/auditEvents.js was not edited. msg_eb8b863f23e1 authorized
  only audit-identity's expected scope list; msg_5a4f205a75f4 authorized only the
  new protectedReads entry in http-audit-unit and required its disclosure test.

## Validation

Failing first: nine tests, zero passed / nine failed before implementation. First
test reproduced a patient saved without staff approval; unreachable API also
saved directly. See tasks.md for intermediate focused results (8/9, 13/13, 15/15).

Final successful commands (Node 24.20.0; synthetic data, no live model calls):

| Suite | Result |
| --- | --- |
| npm test | 584/584 passed; 1 suite; 0 failed/cancelled/skipped; 37.85 s |
| npm run test:eval -- --replay | 36/36 passed, capture 100%, safety 100% |
| npm run test:eval -- --suite rx --replay | 23/23 passed; every Rx metric 100% |
| QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser | 21/21 passed; 0 failed/cancelled/skipped; 10.44 s |
| git diff --check | clean |

Final general replay report (ignored artifact):
eval/reports/2026-12-23T02-05-32-002Z.json. Final Rx report:
eval/reports/rx-8fdec7a5-9ddc-4c9a-ba77-d491fbb1ba93.json.

Earlier full attempts encountered intermittent timing failures and the legacy
expectations above: one completed run had 580 passed, 2 failed and 1 cancelled
(583 tests); a later run had 579 passed and 4 failed (583 tests). Original full
and browser attempts and a serial diagnostic were stopped after long stalls,
so have no complete counts. Two NODE_OPTIONS attempts were rejected before tests
started. Three general replays returned 35/36 with varying execution-error cases;
a retry and the final run returned 36/36. Rx passed 23/23 on both runs.
Isolated bug24/bug25 tests passed 11/11 on this branch and clean origin/main;
isolated eval-replay/staff-access-audit passed 9/9 on both. Clean-main general
replay also passed 36/36. Final successful full/replay runs were actively
monitored under caffeinate; no unrelated runtime or test-timeout changes were
made to obtain green. Browser's final command used runner concurrency 1.

Clarify/checklist/analyze/converge completed: acceptance criteria map to the
tests above; route inventory includes both new routes; permissions and outcome
disclosure fail closed; existing prescriber/DEA protections are retained. No
catalog, parallel-worker sections, clinic memory JSON, .env, GitHub settings,
issues or secrets were changed. No push or PR. No owner action is required to
merge; deployment must supply the documented existing machine credential with
explicit propose permission and the running web API origin.

Branch: jbaker7989/r3-78. The single local commit SHA is in the worker completion
report (not embedded here to avoid a self-referential commit hash).
