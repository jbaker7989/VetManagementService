# Tasks and AC/test map

- [x] AC1: Versioned bounded final reply and tool traces with actual outcome, code and monotonic duration. New tests: Unit collector/bounds/outcomes; actual callback worker integration; synthetic CLI E2E. Record RED before implementation and GREEN after.
- [x] AC2: Redact contacts/secrets/nested values before persistence and console; retain only documented expected fields. New tests: Unit safe serializer/cycles; real serializer+filesystem integration; CLI inspect artifacts. Record RED before implementation and GREEN after.
- [x] AC3: Failed fields retain safe expected/actual and distinguish absent/null/false/zero/empty. New tests: Unit scorer; real evaluation and CLI failure report. Record RED before implementation and GREEN after.
- [x] AC4: Separate capture directory; overwrite reference requires explicit flag; atomic canonical path and collision safety. New tests: Unit identifier/path; real temp filesystem integration; CLI traversal/symlink/collision/overwrite E2E. Record RED before implementation and GREEN after.
- [x] AC5: New tests at unit/integration/E2E; clinical and Rx replay remain compatible. New tests: Focused tests and independent full replay gates. Record RED before implementation and GREEN after.
- [x] Record source baseline, exact test names and log paths; unit/integration/E2E must be distinct tests. See evidence/README.md.
- [x] Implement and refactor only with RED-first evidence retained (RED commit 4a67565).
- [x] Codex independent full relevant regressions and surrounding-code review; Claude fixes with failing regressions.
- [x] Converge requirements/plan/tasks/implementation; no skipped failing gates or fabricated live evidence.
- [x] Commit/push, reviewable PR, verified exact-head CI/upstream SHA; update issue AC and Complete only when all gates pass.


Note: AC rows are checked for worker RED/GREEN only (focused tests, replay and `npm test` on the worker branch). Independent Codex execution, review, converge and publication remain unchecked.

Publication evidence: [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124), pushed head e1e58b4045c60bafe00223b07aeb22f3c5641c56 independently matched by ls-remote and [CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) success (audit/eval/test/docker). Final documentation head must also pass its exact-head checks before the issue is closed; final result is recorded in PR checks and issue completion evidence.
