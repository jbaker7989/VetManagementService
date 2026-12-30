# Claim discovery tasks

- [ ] T1 (AC1, AC2, AC5) Add `test/remediation-340-unit.test.js`. Cover row 10,001, early stop and stable order, a single decision time, short and empty pages, exact boundary exhaustion, and invalid cursors.
- [ ] T2 (AC1, AC3, AC5) Add `test/remediation-340-integration.test.js`. On SQLite and PostgreSQL, race two workers at the real boundary for queued and expired-running jobs. Verify bounded pages, no duplicate work, unchanged backlog, and serialization with a boundary owner change. Check audit and draft linkage.
- [ ] T3 (AC1, AC4, AC5) Add `test/remediation-340-e2e.test.js`. Approve a visit close with signed-in staff, call the real worker, and verify status, one draft, one attempt, and 10,001 untouched rows at a fixed clock.
- [ ] T4 (AC1–AC5) Commit tests and spec, run focused red on the prerequisite code and record expected assertions before editing production.
- [ ] T5 (AC1, AC5) Implement bounded ordered discovery in the existing claim transaction, run green, refactor paging reuse, and rerun.
- [ ] T6 (AC1–AC5) Run #261 paging, switch/admission, lease/recovery and authority regressions. Record evidence and converge.
