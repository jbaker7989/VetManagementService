# Tasks: #151

Legend: [x] done. Each test task names the AC it proves.

## Spec and red
- [x] T1 spec.md, clarify.md, plan.md.
- [x] T2 Unit `test/stale-proposal-seq-unit.test.js`: the gate records `revisionSeq` from `findVersion`. The store accepts the new shape and refuses a malformed one. A legacy shape (no `revisionSeq`) is still accepted and compared by `updatedAt`. An append-only visit proposal still skips the comparison and keeps its re-checks (AC1, AC2).
- [x] T3 Integration `test/stale-proposal-seq-integration.test.js` on SQLite and PostgreSQL: frozen clock, two saves, a stale approval conflicts, the newer record and audit history are intact (patient, visit, bulk upload row). A seeded record with no revisions. A legacy pending row survives a restart and compares by `updatedAt`. A new-shape row survives a restart and still conflicts. A concurrent write from a second store. A whole-state restore in the same millisecond (AC1, AC2, AC3).
- [x] T4 End-to-end `test/stale-proposal-seq-e2e.test.js`: the real HTTP app, an MCP proposal and staff approval under a frozen clock. The result is 409 `conflict`, the newer values are unchanged, and there is exactly one terminal outcome (AC1, AC3).
- [x] T5 Update the contract inventory `test/storage-contract/authority.test.js` for the new port operation.
- [x] T6 Red run in `evidence/red.log`.

## Implementation
- [x] T7 Port and adapters: `latestRevisionSeq` plus the `revisions_record` index (SQLite schema and PostgreSQL 006).
- [x] T8 Store: `findVersion`, `trustedBaseVersion`, `commitChangeIn`.
- [x] T9 Gate `propose` and `baseVersionOf`. Intake `applyRow`.

## Green
- [x] T10 Targeted tests on SQLite and PostgreSQL 16, plus the existing #34, bulk upload, storage contract and durable-state regressions. Results in `evidence/green.log` and `converge.md`.
