# #19 Tenant-scoped audit history and export

Issue https://github.com/jbaker7989/VetManagementService/issues/19

- AC1: Require admin or explicit audit scopes; support bounded validated filters and deterministic snapshot pagination.
- AC2: Expose initiator/executor/reviewer and unknown legacy provenance without protected revisions or sensitive values.
- AC3: Audit reads/exports before bytes, enforce scan/export caps, CSV safety and clinic isolation.

Normative acceptance, interfaces, error paths, concurrency/retry, migration/rollback, resource/redaction limits, observability and required test matrix: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md. Read constitution first.
