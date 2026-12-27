# Requirements checklist: DEP-04 (#209)

- [x] Story and both live GitHub acceptance criteria are copied verbatim with their IDs (AC1, AC2).
- [x] The round 16 plan detail for each AC is captured and mapped to functional requirements FR-1…FR-10.
- [x] Every requirement is testable and names its observable outcome (records, ledger, event, retained copy, exit code).
- [x] Rerun, partial failure, mismatched clinic identity and nonempty target each have an explicit decision (FR-6, FR-7).
- [x] Exit status and safe diagnostics are specified (FR-8); no path, value, clinic ID or driver text is printed.
- [x] Startup-side readiness gates and database clinic binding are preserved (FR-2).
- [x] The operator sequence before startup is a documentation requirement (FR-10).
- [x] Synthetic fixtures only; tracked clinic files are not read (FR-9).
- [x] Unit, integration and end-to-end tests are each mapped to an AC (tasks.md).
- [x] Out-of-scope items are named (DEP-05 roster, DEP-07 snapshots, #196 prescription code).
- [x] No unresolved `[NEEDS CLARIFICATION]` markers remain (six clarifications recorded in spec.md).
