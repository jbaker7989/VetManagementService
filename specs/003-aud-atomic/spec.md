# #15: Atomic clinical mutations and audit transaction

Issue: https://github.com/jbaker7989/VetManagementService/issues/15

## Requirements and acceptance
- AC1: Clinical mutation and evidence commit in one durable transaction; append failure rolls back.
- AC2: Versioned allowlisted event envelope and protected revision references preserve trusted identity.
- AC3: Concurrent writes, retry dedupe, conflicts, restart/crash recovery, validated migration and export event IDs work.

The normative architecture, edge cases, recovery and identity boundaries are in docs/product/02-planning-and-alignment/cycle-1-audit-development-plan.md and three-cycle-shared-contract.md. Preserve OIDC and local/cloud portability. Three distinct new unit, real integration and normal-entry E2E tests are mandatory. No production completion claim before integrated gates and independent review.
