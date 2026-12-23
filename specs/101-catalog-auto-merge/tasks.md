# Tasks

- [x] Read constitution, round 3 plan and issue #101; clarify K1/K2 and actual CI jobs.
- [x] Write and run failing tests: isolated gates and boundaries (AC1/2), CLI file
  integration and real process (AC3), fake-gh merge policy (AC5/6), publish (AC4).
- [x] Implement gates, CLI, repository safety and workflow (AC1–6).
- [x] Document owner setup and limitations (AC7).
- [x] Run focused tests, actionlint, npm test and both replay suites; converge.
- [x] One local commit with required co-author, no push or PR.

Failing-first evidence (Node 24.20.0): initial
`node --test test/catalog-gates.test.js`: 15 tests, 0 passed / 15 failed;
missing gate/CLI modules, missing policy function, and missing published report.
Coordinator disabled-source regression: 1 test, 0 passed / 1 failed (source gate
incorrectly passed); fixed only after observing failure. Executable auto-merge
regression: 1 test, 0 passed / 1 failed (merge commit lacked artifact link), then
implemented link propagation. Final focused suite: 29/29 passed (18 new story
tests plus 11 existing refresh tests), covering unit, filesystem/API integration
and real CLI processes with executable fake gh. Full evidence is in converge.md.
