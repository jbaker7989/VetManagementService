# Tasks #15

- [x] Read issue, constitution and committed shared contract.
- [x] Map AC1–AC4 to named new unit, real datastore integration and normal-entry E2E tests (table below).
- [x] Add tests before code and capture expected RED evidence (evidence/red.log: base 6abdea3 + new tests, 17 reported failing, 0 pass; defect reproduced `'After' !== 'Before'`).
- [x] Implement ACs with identity, error, retry and resource boundaries from shared plan.
- [x] Run focused green checks and record exact command/count/log evidence (evidence/green-focused.log 20/20; evidence/full-node-suite.log 159/159; evidence/docker-suite.log).
- [x] Reconcile checklist, analysis and converge with implementation.
- [ ] Codex independently runs integrated focused, full Node and Docker suites.
- [ ] Update issue Done with evidence, then independent Claude review/fix gate.
- [ ] Final cycle commit and ordinary push verified against remote SHA.

## AC → test map (new tests)
| Level | File | Test | AC |
|---|---|---|---|
| Unit | test/audit-events.test.js | `#15 unit 15-B: buildAuditEvent creates a versioned envelope with stable IDs and explicit identities` | 15-B |
| Unit | test/audit-events.test.js | `#15 unit 15-B: metadata allowlist rejects values, unknown keys and nested objects` | 15-B |
| Unit | test/audit-events.test.js | `#15 unit 15-B: public input cannot set server fields, invalid actions, clinic mismatches or unbounded scopes` | 15-B |
| Unit | test/audit-events.test.js | `#15 unit 15-B/C: changed field names carry no values and fingerprints are key-order stable` | 15-B/C |
| Integration (real SQLite file) | test/storage-authority.test.js | `15-A RED reproduction: an evidence append failure never leaves a partial clinical mutation` (bug-first) | 15-A |
| Integration | test/storage-authority.test.js | `15-A: a real audit-table insert failure rolls the clinical mutation back across restart` (DB trigger outage + child-process restart) | 15-A |
| Integration | test/storage-authority.test.js | `15-B: committed mutation event is allowlisted and references a protected revision` | 15-B |
| Integration | test/storage-authority.test.js | `15-C: concurrent writers in separate processes preserve every operation with unique ordered events` | 15-C |
| Integration | test/storage-authority.test.js | `15-C: request retries dedupe mutation and event, conflicting reuse is rejected, across restart` | 15-C |
| Integration | test/storage-authority.test.js | `15-A/C/D: process termination before and after COMMIT recovers consistently on restart` (SIGKILL child) | 15-A/C/D |
| Integration | test/storage-authority.test.js | `15-D: validated legacy migration imports once, keeps provenance and never re-reads stale JSON` | 15-D |
| Integration | test/storage-authority.test.js | `15-D: malformed or partial legacy input fails closed without creating authority, then imports after repair` (4 subtests) | 15-D |
| Integration | test/storage-authority.test.js | `15-B: public appendAuditEvent is a durable boundary that rejects mismatches and values; health fails closed` | 15-B |
| E2E (HTTP + restart + CLI) | test/storage-e2e.test.js | `#15 e2e 15-A/B/C: HTTP assignment commits visit and event together; restart and CLI export observe the same event` | 15-A/B/C |
| E2E (HTTP) | test/storage-e2e.test.js | `#15 e2e 15-A/B: HTTP structured upload confirm commits every patient with its own event` | 15-A/B |
| E2E (CLI) | test/storage-e2e.test.js | `#15 e2e 15-D: CLI restore and revert route through the authority, retain the audit chain and refuse foreign clinics` | 15-D |

| Unit (regression) | test/audit-events.test.js | `#15 unit 15-C regression: operation fingerprints bind trusted principals, not just the input` | 15-B/C |
| Integration (regression) | test/storage-authority.test.js | `#15 integration 15-B/C regression: request replay is bound to the bound clinic and the trusted principals` (bug-first; in-process + child process) | 15-B/C |
| Integration (regression) | test/storage-authority.test.js | `#15 integration 15-B regression: appendAuditEvent replay is bound to clinic and actor` | 15-B |

Support: test/helpers/storage-child.js (real separate OS process; crash hooks are createStore options, not env).

## Legacy tests adjusted (architecture change, guarantees preserved)
- test/health.test.js `readiness accepts fresh storage...` and `SEC-002 malformed patient and visit rows...`: after cutover, JSON files are projections, so malformed rows are injected into and repaired in the authority's `records` table; a pre-import `{}` patients.json case is retained (503, then 200 after repair).
- test/helpers/app.js: `createTempStore().close()` also closes the store connection.
