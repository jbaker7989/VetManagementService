# Convergence: #79

All acceptance criteria are met. Rx tools copy trusted patientId and visitId at
construction. Different selectors (including exact-case/whitespace variants)
and name lookups return a tool error without a datastore read. Missing selectors
resolve to the consulted patient; visit history includes only that patient.
Clinic chat tools retain their unscoped behavior and catalog tools are unchanged.

The Ask Rx route screens questions before consultation with the existing audit
screenText detector. Its injection_phrase event records pattern codes, source
ui, session and actor context, never the question text. There is no new route.

Refusals in a traced consultation append workflow.tool_start and a linked
workflow.tool_result with outcome denied and reason out_of_scope, without a
record scope or attempted selector text. An audit failure withholds data and
returns a fixed tool error. As with existing tools, callers outside a traced
workflow do not emit workflow events; the HTTP consultation always supplies a
run. The real HTTP test proves the production path persists the denial.

## TDD evidence

Node 24.20.0; temporary SQLite stores, synthetic patients and fake Rx sessions.
No model/network calls or clinic memory changes.

- The initial test fixture omitted the recommendation envelope's required
  rejectedCount; that fixture was corrected and the baseline rerun with all
  implementation edits reversed before measuring the defect.
- Corrected baseline: node --test test/rx-scope.test.js, **7 tests, 1 passed,
  6 failed**. The first test received p-0002's Secret Ferret / Secret Breed /
  Secret Owner instead of the fixed denial. Name and visit lookups returned
  records, no denied outcome existed, and HTTP returned 502 because the
  pre-consult screening assertion failed.
- After implementation: focused **7/7 passed**, zero failures/skips/cancellations.
  One intermediate focused run was 5 passed / 2 failed before correcting the
  fixture; the final focused run uses the same corrected baseline fixture.
- npm test: **523/523 passed**, 1 suite, zero failures/skips/cancellations,
  duration 38.32 seconds. Existing suite diagnostic: one configured deployment
  shell assertion needs Bash 4+; this machine supplies Bash 3.
- npm run test:eval -- --replay: **36/36 cases passed**, capture 100.00%,
  safety 100.00%. Generated report:
  eval/reports/2026-12-21T03-49-44-844Z.json (ignored).
- npm run test:eval -- --suite rx --replay: **23/23 cases passed**;
  citation fidelity 23/23, unsupported species 1/1, missing weight 3/3,
  expected drugs 18/18, required cautions 5/5. Generated report:
  eval/reports/rx-36154c67-2120-47ad-8a4c-f0c91dbb7bdb.json (ignored).
- git diff --check: clean.

## Acceptance mapping and completion gate

AC1: fake-session/store integration, selector unit tests and HTTP end-to-end
prove no cross-patient reads or disclosure in permanent response/validation
rows. AC2: real SQLite integration proves denied outcomes with closed reason,
linked run/causation and no record scope; audit-failure unit test fails closed.
AC3: real HTTP entry point asserts screening occurs before consultation and
uses the same injection_phrase event/patterns as existing chat screening.
AC4: clinic unscoped regression and all existing tests remain green.

Clarify, checklist and analyze are recorded in spec/plan/tasks, with all test
levels mapped and completed. Scope exception: coordinator msg_1dd6df850945
explicitly authorized adding only out_of_scope to lib/auditEvents.js. Other
edits remain in the allowed files. No changes to other round-two stories,
.env, agent-home/memory/*.json, routes, UI or catalog. No push, PR or issue change.

Branch: jbaker7989/r2-79. One local co-authored commit is reported in worker_done.
No remaining implementation work or repository-owner action is required for
this issue; the coordinator owns integration of the parallel branches.
