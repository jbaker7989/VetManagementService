# Analyze #21

Cross-artifact consistency check (spec.md ↔ plan.md ↔ tasks.md ↔ code ↔ tests), run after GREEN.

| Check | Result |
|---|---|
| Every spec requirement (A1-A5, B1-B5, C1-C4, R1-R3) maps to at least one new named test | Yes (tasks.md map). R3 is also covered by existing #15/#23 tests that still pass unchanged. |
| Each level is present: unit, real-boundary integration, normal-entry E2E | Yes: 10 unit, 6 integration (real files, SQLite, child process), 2 E2E (CLI processes, OIDC sign-in over HTTP, `node server.js`). |
| No essential boundary mocked or skipped | Yes. SQLite, files, the CLI, HTTP and OIDC (local fixture provider) are real. 0 skipped. |
| Pinned interfaces match code | Yes. `store.importLegacyAuditBatch(input)` as contracted. Added read-only `previewLegacyImportRows` and `readLegacyHistoryState` (metadata access, allowed by the plan). |
| Ownership respected | Edited only: new lib/legacyClassification.js, lib/legacyHistoryImport.js, scripts/legacy-history-import.js, docs/devops/legacy-history-import.md, tests; additive sections in lib/store.js (separate #21 section + Object.assign), lib/storage/sqliteAuthority.js (ledger table/tx ops), lib/storage/authorityPort.js (comment), lib/storage/legacyImport.js (discovery/scan), lib/storedRecords.js (ID guard), lib/auditEvents.js (vocabulary), lib/auditHistory.js (projection), README pointer, 2 regression tests. No package.json, assignment, archive, OIDC or clinic-guard edits. |
| #24 disjointness | #21 store code sits outside `mutate`/`commitChangeIn`/`assignOpenVisit`; its imports are on a separate line from #24's. |
| Constitution: tests first, RED for the expected reason | Yes. RED at bd6baf3: modules missing (unit/integration), CLI missing (E2E 1), and E2E R-3 `/readyz` 200 !== 503 reproduces the cycle 1 defect. |
| Ambiguities | Resolved in clarify.md Q1-Q10, each within the approved minimal classification. No retention or mapping approval is assumed. |
