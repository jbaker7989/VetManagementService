# Tasks and AC/test map

- [ ] AC1: API accepts asc/desc, asc default; clinic/filter/order-bound cursor, bounded deterministic snapshot paging. New tests: Unit descending cursor/query/scan; real SQLite sparse multi-chunk integration; spawned HTTP paging. Record RED before implementation and GREEN after.
- [ ] AC2: History reads and concurrent appends stay outside captured watermark. New tests: Real SQLite plus real HTTP self-audit and concurrent append integration/E2E. Record RED before implementation and GREEN after.
- [ ] AC3: History defaults newest first; accessible oldest toggle resets paging and ignores stale responses. New tests: Browser normal entry default/toggle/reset/race plus request-state unit. Record RED before implementation and GREEN after.
- [ ] AC4: Export remains ascending and documented. New tests: Real HTTP export integration and API docs. Record RED before implementation and GREEN after.
- [ ] AC5: Boundary paging, opposite-order refusal and cross-clinic isolation have new coverage. New tests: Unit plus real-boundary integration and browser/HTTP E2E. Record RED before implementation and GREEN after.
- [ ] Record source baseline, exact test names and log paths; unit/integration/E2E must be distinct tests.
- [ ] Implement and refactor only with RED-first evidence retained.
- [ ] Codex independent full relevant regressions and surrounding-code review; Claude fixes with failing regressions.
- [ ] Converge requirements/plan/tasks/implementation; no skipped failing gates or fabricated live evidence.
- [ ] Commit/push, reviewable PR, verified exact-head CI/upstream SHA; update issue AC and Complete only when all gates pass.

