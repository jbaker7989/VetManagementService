# Tasks #21

- [x] Issue and measurable ACs linked to detailed cycle3 plan.
- [x] Record current blockers without completion claims (none block #21; #18 retention is separate).
- [x] Confirm prior-cycle gate (be1e3b3) and shared ownership contract; #24 (edefcb9) store section kept disjoint.
- [x] Spec/plan/clarify/checklist with pinned interfaces committed before tests (bd6baf3).
- [x] Three new test levels FIRST (18 new tests), named AC map below, expected RED (evidence/red.log at bd6baf3).
- [x] Claude implementation: vocabulary, classification, ledger schema, store import transaction, orchestration, CLI, projection, R-3 guard.
- [x] Focused GREEN and full Node suite recorded (evidence/green-focused.log, evidence/full-node.log).
- [x] Updated incompatible legacy expectations with justification (2 tests, see converge.md).
- [x] Operator docs: docs/devops/legacy-history-import.md, README pointer.
- [ ] Codex focused/full Node/Docker/browser suites on the integrated tree.
- [ ] Eligible issue Done then independent Claude review/fix gate.
- [ ] Final report/commit/push/upstream SHA verified (coordinator).

## New tests and AC map

| Level | Test (file: name) | AC |
|---|---|---|
| Unit | legacy-history-unit: a verified legacy change keeps its original time, allowlisted field names and recorded actor, never values | B1, B2, B3, C2 |
| Unit | legacy-history-unit: missing identity is explicit unknown and unverified claims are dropped; IP and session never become identity | B3 |
| Unit | legacy-history-unit: malformed, unsupported, mistimed, foreign-clinic and non-referenceable rows are rejected with closed codes | B1, C1, A4 |
| Unit | legacy-history-unit: tool calls keep only the closed tool name; arguments, IPs and sessions are never copied | C2 |
| Unit | legacy-history-unit: row identity is stable across file names and key order, and repeats are distinguished by occurrence | A2 |
| Unit | legacy-history-unit: coverage reports the cutoff, source intervals, gaps and closed uncertainty codes | B4 |
| Unit | legacy-history-unit: accepted, rejected and duplicate counts must reconcile exactly to the source total | C1 |
| Unit | legacy-history-unit: imported provenance is a closed vocabulary and ordinary audit input cannot forge server fields | A5, B2 |
| Unit | legacy-history-unit (R-3): a stored record ID that an audit scope cannot name is invalid with a value-free message | R1, R2 |
| Unit | legacy-history-unit: history projection marks imported provenance, legacy attribution and the run's cutoff and gaps | B5 |
| Integration (real files + SQLite) | legacy-history-integration: retained sources are inventoried by hash and count; dry-run writes nothing; apply, re-apply, restart and a renamed copy never duplicate | A1, A2, A3, C1 |
| Integration | legacy-history-integration: supplied logs and overlapping exports count malformed rows, tails and collisions; appended sources import only new rows | A3, A4, B3, B4, C1, C2 |
| Integration (+ real child process) | legacy-history-integration: a real process crash after a committed batch and a rolled-back batch never duplicate or lose rows | A3, C1 |
| Integration | legacy-history-integration: large exports import in bounded batches; over-cap and mid-run-modified sources refuse before any write | C3, C4 |
| Integration | legacy-history-integration: the trusted import is unreachable through appendAuditEvent or forged batches; unbound or mismatched clinics refuse | A5 |
| Integration | legacy-history-integration (R-3): a non-token legacy ID refuses cutover and readiness with value-free guidance; malformed collections still fail closed | R1, R2, R3 |
| E2E (CLI processes + OIDC + HTTP + SQLite) | legacy-history-e2e: the migration CLI dry-runs, applies and re-applies; a signed-in admin sees imported provenance, cutoff and gaps in history and export | A1, A3, B1, B2, B4, B5, C1, C2 |
| E2E (`node server.js` + CLI) | legacy-history-e2e (R-3): node server.js fails readiness on a non-token legacy ID while live, and check-ids gives value-free repair guidance | R1, R2 |
| Regression (updated) | cycle1-review: review #16 e2e: a legacy ID the audit scope cannot name fails closed without disclosing the page | R1, C2 |
| Regression (updated) | duplicate-identifiers: #23 unit: validator rejects duplicate patient and visit IDs, keeps unique legacy and cross-collection IDs | R1, R3 |
