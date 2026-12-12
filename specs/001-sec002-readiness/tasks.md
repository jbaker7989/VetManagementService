# SEC-002 tasks

- [x] T001 Unit regression: malformed, nested, and legacy stored-record behavior (FR-1, FR-3).
- [x] T002 Integration regression: patients and visits through both GET/HEAD readiness aliases, generic no-store failure, liveness and repair (FR-1, FR-2, FR-4, FR-5).
- [x] T003 Container end-to-end: persistent synthetic volume transitions malformed → repaired → served (FR-1, FR-2, FR-4).
- [x] T004 Add shared `validateStoredCollection` and call from `createStore.checkReady()` (FR-1, FR-3).
- [x] T005 Run full Node and Docker suites and record outcomes (all pass; see `converge.md`).
