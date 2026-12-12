# Tasks #19

- [x] Issue, constitution, dependency gates and ownership contract identified.
- [x] Analyze source and pin concrete tests for AC1/2/3 (analysis.md).
- [x] Add >=3 NEW distinct unit/real-integration/entry-point E2E tests FIRST (14 new tests; map below).
- [x] Capture expected RED (evidence/red.log) before production code.
- [x] Implement full ACs and edge cases from cycle2 plan.
- [x] Record focused GREEN and full Node suite with exact commands/counts/logs/limits (converge.md).
- [x] Reconcile clarify/checklist/analyze/converge.
- [ ] Codex integrated (#25 -> #17 -> #19) focused/full Node/Docker/browser suites pass.
- [ ] Done evidence then independent Claude review/fix gate.
- [ ] Final report commit/push and upstream SHA verified (coordinator).

## New tests and AC map
| Level | Test (file: name) | AC |
|---|---|---|
| Unit | audit-history-unit: history filters are strictly validated and tenant selectors or repeated parameters are refused | AC1 |
| Unit | audit-history-unit: cursors bind position, upper watermark, filter fingerprint and clinic and never grant authority | AC1 |
| Unit | audit-history-unit: only staff admins or machines with the explicit audit scope may read or export tenant history | AC1 |
| Unit | audit-history-unit: CSV cells are always quoted and spreadsheet formulas are neutralized | AC3 |
| Unit | audit-history-unit: bounded scans stop at the upper watermark and return progress even when nothing matches (includes short-read regression) | AC1, AC3 |
| Unit | audit-history-unit: filters match time, action, record, any principal and outcome inside the bound clinic only | AC1, AC3 |
| Unit | audit-history-unit: projection shows initiator, executor and reviewer, unknown and legacy provenance, and no protected revision | AC2 |
| Unit | audit-history-unit: handlers commit read/export evidence before any byte and fail closed with a generic 503 (added after GREEN; characterization, see converge) | AC3 |
| Integration (real SQLite + HTTP socket) | audit-history-integration: audit scopes are explicit; ordinary read, wrong audit scope, anonymous and selectors are refused and persisted | AC1, AC3 |
| Integration | audit-history-integration: a real SQLite audit capture outage returns a generic 503 with no history bytes | AC3 |
| Integration | audit-history-integration: scans over 10000 events page with progress cursors even with zero matches, and over-limit exports are refused whole | AC1, AC3 |
| Integration | audit-history-integration: copied foreign-clinic rows never appear, unbound legacy rows are marked and protected values stay out | AC2, AC3 |
| E2E (real OIDC sign-in, HTTP, SQLite) | audit-history-e2e: a signed-in admin searches, pages and exports linked history; each read is durably self-audited outside its snapshot | AC1, AC2, AC3 |
| E2E | audit-history-e2e: veterinarian sessions, cross-clinic cursors and tenant selectors are denied | AC1, AC3 |
| E2E (+#17, combined tree) | audit-history-e2e: an admin's HTTP chat run, proposal, approval and committed change are reconstructable through normal HTTP history | AC1, AC2 |
| E2E (corrected at integration) | audit-history-e2e: veterinarian sessions, cross-clinic cursors and tenant selectors are denied (null-clinic items must be explicit unbound_legacy) | AC2, AC3 |
| Regression (updated) | http-audit-unit: every registered HTTP route is in the documented route inventory (disclosure list adds the two routes) | AC3 |
