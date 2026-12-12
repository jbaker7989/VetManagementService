# #15: Atomic clinical mutations and audit transaction

Issue: https://github.com/jbaker7989/VetManagementService/issues/15

## Requirements and acceptance
- AC1 (15-A): Clinical mutation and evidence commit in one durable transaction; append failure rolls back and leaves prior state after restart.
- AC2 (15-B): Versioned allowlisted event envelope (schemaVersion 1; eventId, sequence, timestamp, clinicId, actor/initiator/reviewer, action, target/scope, outcome, requestId, causationId, runId, metadata, protectedRevisionRef) preserves trusted identity; sensitive values never enter metadata; public append rejects clinic mismatch and metadata values.
- AC3 (15-C): Concurrent writes preserve every operation; a request retry dedupes mutation and event; conflicting reuse is rejected; durable event export dedupes by eventId.
- AC4 (15-D): Validated JSON migration, readiness, backup and restore work through canonical storage; the authority port keeps managed SQL possible.

The normative architecture, edge cases, recovery and identity boundaries are in docs/product/02-planning-and-alignment/cycle-1-audit-development-plan.md and three-cycle-shared-contract.md. Operational details are in docs/devops/storage-authority.md. Preserve OIDC and local/cloud portability. Three distinct new unit, real integration and normal-entry E2E tests are mandatory. No production completion claim before integrated gates and independent review.
