# Analysis: spec ↔ plan ↔ tasks consistency (#209)

Run before implementation.

| Check | Result |
|---|---|
| Every AC has a requirement | AC1 → FR-1…FR-8, FR-10; AC2 → FR-9, FR-10 |
| Every requirement has a task | FR-1/2 → T8; FR-3/8 → T9; FR-4 → T7; FR-5/6/7 → T6, T8; FR-9 → T1, T10, T11; FR-10 → T12 |
| Every AC has unit, integration and e2e coverage | AC1: T2, T3, T4. AC2 has no logic to unit-test; it is covered by the integration fixture use and the e2e tracked-file/fixture check. The story's three-level gate is met through AC1. |
| Bug-style reproduction first | T3 starts with the reported defect: a store opened on a directory holding legacy files imports them (and a marker binds the clinic). |
| Plan ownership (round 16) | `lib/store.js` edits limited to startup (`loadLegacy`, `getClinicBinding`, `bindClinic`) and the new import method; no prescription code (#196), no session/proxy wiring (#180), no audit sink (#245), no metrics (#236). No migration file needed (no schema change). |
| Constitution | Spec Kit artifacts, TDD with saved red/green, three levels mapped to ACs. |
| Terminology | "ledger" = meta `migration_provenance`; "retained copy" = `backups/legacy-import-<time>/`; "audit" = `storage.migrate` event. Used consistently. |
| Conflicts found | Clarification 1 keeps the zero-count `storage.migrate` on a new database, so existing event-count tests stay valid. Clarification 3 narrows the rerun identity to the collection files; spec FR-6 states it. No remaining inconsistency. |
| Risk | Broad test churn from bootstrap-seeded fixtures (T11). Mitigation: one helper, mechanical conversion, full-suite comparison with the baseline. |
