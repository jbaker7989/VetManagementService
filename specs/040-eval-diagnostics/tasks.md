# Tasks and AC/test map

- [ ] AC1: Versioned bounded final reply and tool traces with actual outcome, code and monotonic duration. New tests: Unit collector/bounds/outcomes; actual callback worker integration; synthetic CLI E2E. Record RED before implementation and GREEN after.
- [ ] AC2: Redact contacts/secrets/nested values before persistence and console; retain only documented expected fields. New tests: Unit safe serializer/cycles; real serializer+filesystem integration; CLI inspect artifacts. Record RED before implementation and GREEN after.
- [ ] AC3: Failed fields retain safe expected/actual and distinguish absent/null/false/zero/empty. New tests: Unit scorer; real evaluation and CLI failure report. Record RED before implementation and GREEN after.
- [ ] AC4: Separate capture directory; overwrite reference requires explicit flag; atomic canonical path and collision safety. New tests: Unit identifier/path; real temp filesystem integration; CLI traversal/symlink/collision/overwrite E2E. Record RED before implementation and GREEN after.
- [ ] AC5: New tests at unit/integration/E2E; clinical and Rx replay remain compatible. New tests: Focused tests and independent full replay gates. Record RED before implementation and GREEN after.
- [ ] Record source baseline, exact test names and log paths; unit/integration/E2E must be distinct tests.
- [ ] Implement and refactor only with RED-first evidence retained.
- [ ] Codex independent full relevant regressions and surrounding-code review; Claude fixes with failing regressions.
- [ ] Converge requirements/plan/tasks/implementation; no skipped failing gates or fabricated live evidence.
- [ ] Commit/push, reviewable PR, verified exact-head CI/upstream SHA; update issue AC and Complete only when all gates pass.

