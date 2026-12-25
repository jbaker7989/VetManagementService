# Tasks and test evidence

Red: `evidence/red.log` (the modules did not exist). Tests: `test/ma-autonomy.test.js` and `test/ma-autonomy-e2e.test.js`.

| Story | Unit | Integration | End-to-end |
|---|---|---|---|
| MA-15 | only real transitions are events | same transaction, lease, retry, staleness | admin turns agents on, closing a visit drafts by itself |
| MA-16 | deployment switch is strict | off by default, switching off discards work | admin-only over HTTP |
| MA-18 | code sets every price | approved bill gets the office charge | MA-15/16/18/19 |
| MA-19 | invented numbers, drugs and links refused | only a vet can approve | MA-15/16/18/19 |
| MA-20 | code fills the date | suggests a date, then drafts, without looping | MA-20/21 |
| MA-21 | red flags; model limits | emergency with no model call | MA-20/21 |

- [x] Failing tests first
- [x] Implementation
- [x] Full suite
- [ ] MA-32 (#163) evaluation gate and triage suite, required before a real clinic
- [ ] MA-36 (#167) bill, summary and reminder suites, required before a real clinic
- [ ] MA-35 browser tests
- [ ] PostgreSQL contract tests against a real server (CI)

## PR #168 review fix (2026-12-25)
- [x] A specialist turn that times out is now aborted before its session is disposed, as Rx turns are (#84). A missing registry timeout falls back to 120 s, the same default the job lease uses. Failing first: `evidence/specialist-timeout-red.log` (abort never called). Test: `test/ma-specialist-timeout.test.js`.
