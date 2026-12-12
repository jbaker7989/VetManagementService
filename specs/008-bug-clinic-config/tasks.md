# Tasks #25

- [x] Issue, constitution, dependency gates and ownership contract identified.
- [x] Analyze source and pin concrete tests for AC1/2/3 (see analysis.md).
- [x] Add >=3 NEW distinct unit/real-integration/entry-point E2E tests FIRST (`test/bug25-clinic-binding.test.js`, 5 tests).
- [x] Capture expected RED (bug first failure reproduces actual defect): in-process and spawned server both returned 200 with the bound record (`cycle2-bug25-red.log`).
- [x] Implement full ACs and edge cases from cycle2 plan (`lib/clinicBindingGuard.js`, `store.getClinicBinding`, server `ensureClinicBinding`).
- [x] Record focused GREEN, exact commands/counts/logs/limits (converge.md).
- [x] Reconcile clarify/checklist/analyze/converge.
- [ ] Codex integrated/full relevant suites pass (coordinator).
- [ ] Done evidence then independent Claude review/fix gate.
- [ ] Final report commit/push and upstream SHA verified.

## Test -> AC map (all in test/bug25-clinic-binding.test.js)
| Level | Test name | ACs |
|---|---|---|
| Unit | `#25 unit: guard allows unbound local and matching clinics, refuses missing/mismatched configuration generically` | AC1, AC2 (matching allowed, generic error), AC3 (unbound allowed, deleted marker cannot erase SQL binding) |
| Integration (real marker + SQLite, close/reopen) | `#25 integration: getClinicBinding reports actual marker and SQLite identities across close/reopen` | AC1, AC3 |
| Integration (real marker + SQLite) | `#25 integration: a malformed marker on a legacy volume is refused before the authority imports anything` | AC3 (no import under unvalidated marker) |
| Integration (real HTTP socket + real store) | `#25 integration: createApp on the retained bound volume blocks anonymous, machine and mismatched access` | AC1, AC2 (503 generic, /livez 200, matching machine 200, OIDC 401 not 503) |
| E2E (spawned `node server.js`, real volume) | `#25 e2e: node server.js without VET_CLINIC_ID on a bound volume returns 503 with no records; unbound local stays 200` | AC1, AC2, AC3 |
