# Tasks #18 (software lane)

- [x] Issue and measurable ACs linked to detailed cycle3 plan.
- [x] Record current blockers without completion claims.
- [x] Refine spec/clarify/plan(contracts)/analysis/checklist for the software lane before code.
- [x] Verify and pin a real local S3-compatible Object Lock provider (Versity v1.12.0 by digest).
- [x] Write the new tests FIRST (below) and capture expected RED (evidence/red.log).
- [x] Implement lib/archive/*, scripts/archive.js, fixture runner; GREEN (evidence/green-archive.log, evidence/full-node-suite.log).
- [x] Operator runbook (docs/devops/archive-runbook.md) and converge.md with commands/versions/counts/limitations.
- [x] Commit focused changes (no push/merge/issue closure).
- [x] Follow-up (task_ccf88c98dd1d): PutObject-only writer + operator reconcile, persisted batch intent, unbound-legacy/#21 provenance; tests first, RED/GREEN in evidence/*followup*.
- [ ] BLOCKED (product/infra): approved independent target, production identities and approved retention/hold/disposition policy.
- [ ] Codex independent focused/full Node/Docker/provider gates.
- [ ] Independent Claude review/fix gate; issue Done only after blockers clear.

## New tests and AC map

Commands: unit in `npm test` (`test/archive-unit.test.js`); provider integration + CLI E2E in `npm run test:archive`
(`test/archive/*.archive.test.js`, real Versity container started/removed by `scripts/test-archive.js`).

| Level | Test (file: name) | SW | Issue AC |
|---|---|---|---|
| Unit | archive-unit: draft, unapproved, test-in-production and default-less policies are refused | SW-11 | AC3 |
| Unit | archive-unit: projection keeps only allowlisted metadata and never copies protected revisions or values | SW-1, SW-6 | AC1, AC3 |
| Unit | archive-unit: batches are bounded, class-homogeneous and stop at unclassified actions | SW-2, SW-11 | AC2, AC3 |
| Unit | archive-unit: manifests are deterministic, chained and signed; tampering, reordering, gaps and wrong keys are detected | SW-2, SW-3 | AC2 |
| Unit | archive-unit: hold and disposition cases require an enabled policy, two distinct approvers and exact versions | SW-12 | AC3 |
| Unit | archive-unit: retry backoff is finite and bounded | SW-8 | AC2 |
| Unit | archive-unit: pre-binding events keep an explicit unbound-legacy null clinic, #21 provenance is kept, other clinics stay refused | SW-1, SW-6 | AC1, AC2 |
| Unit | archive-unit: a pending batch intent is persisted before send and operator reconciliation fails safe | SW-4, SW-5 | AC1, AC2 |
| Integration (real provider) | archive-provider: writer and verifier identities are denied every mutation outside their role and compliance locks deny root deletes | SW-9 | AC1 |
| Integration (provider + SQLite + webhook) | archive-provider: an existing key halts the PutObject-only writer for operator reconciliation, which acknowledges identical evidence and quarantines a conflicting object | SW-4, SW-5, SW-9 | AC1, AC2 |
| Integration (provider + SQLite + process kill) | archive-provider: a crash after provider ACK and before checkpoint needs operator reconciliation and creates no duplicate versions | SW-5 | AC1, AC2 |
| Integration (provider + SQLite + 2x SIGKILL + new events) | archive-provider: a persisted batch intent is replayed verbatim after SIGKILL even when new same-class source events arrive | SW-5 | AC1, AC2 |
| Integration (provider outage + real HTTP webhook) | archive-provider: an outage keeps source authority, reports backlog age and delivers an alert, then catches up | SW-8, SW-7 | AC2 |
| Integration (SQLite) | archive-provider: a store bound to another clinic or a copied foreign-clinic event is refused generically | SW-6, SW-7 | AC1, AC2 |
| Integration (provider) | archive-provider: version-aware verification flags new versions and delete markers and still reads the original | SW-3 | AC2 |
| Integration (provider) | archive-provider: legal holds and disposition follow approved synthetic cases and provider locks | SW-12 | AC3 |
| E2E (CLI) | archive-cli: operator archives, verifies and restores into isolated storage after the source is removed | SW-1..5, SW-10 | AC1, AC2 |
| E2E (CLI) | archive-cli: draft and test-in-production policies are refused before any object is written | SW-11, SW-13 | AC3 |
| E2E (CLI) | archive-cli: an unreachable target exits with backlog status and writes an operator alert without secrets | SW-7, SW-8 | AC2 |
| E2E (CLI: store guard order + #21 import CLI + archive CLI) | archive-cli: a clinic migrated before binding with #21 imported history archives, reconciles, verifies and restores with explicit unbound-legacy provenance | SW-1, SW-4, SW-6, SW-10 | AC1, AC2 |
