# Tasks: #233

- [x] T1 Read the issue, the round-15 plan section, the constitution and the #217 harness. (spec.md, clarify.md)
- [x] T2 Red: write `evidence/delay-observation.mjs` and run the unchanged old test with it; record `timed out waiting for three proposals` in `evidence/red.log` (AC3).
- [x] T3 Write `test/helpers/approvalRace.js`: controlled clock, recorded and settled barriers, evidence helper (AC1).
- [x] T4 Unit `test/approval-race-clock-unit.test.js` (AC1):
  - `233 unit (AC1): the controlled clock moves the injected now and fires mocked expiry timers only when it reaches them`
  - `233 unit (AC1): the proposal recorded barrier hands out ids in proposal order once each is decidable`
  - `233 unit (AC1): the sweep deadline boundary: pending just before the deadline, due at it, and refused after`
  - `233 unit (AC1): the in-process timer boundary: one millisecond early nothing settles, at the deadline it expires once`
- [x] T5 Integration `test/agent-workflow-integration.test.js`, real SQLite authority (AC1, AC2):
  - `17 integration AC3 (#233 AC1): reject, cancellation and expiry each settle once with a durable terminal and no mutation`
  - `17 integration AC3 (#233 AC2): approve before expiry and expiry before approve each settle once, and the losing decision changes nothing`
- [x] T6 E2E `test/approval-race-e2e.test.js` (AC2, AC3):
  - `233 e2e (AC2/AC3): chat turns through the HTTP approval endpoint settle once in both race orders, and the loser changes nothing`
- [x] T7 Green under the same preload (first timer, and every short timer) in `evidence/green.log` (AC3).
- [x] T8 Loaded repeat runs (≥100) with `evidence/trials.sh`; record in `evidence/trials.log` (AC3).
- [x] T9 Full `npm test` without PostgreSQL and with a disposable PostgreSQL 16; `git diff --check`. (converge.md)
