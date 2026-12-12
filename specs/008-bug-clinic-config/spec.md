# #25 Preserve authentication on retained bound volumes

Issue https://github.com/jbaker7989/VetManagementService/issues/25

- AC1: Missing or mismatched clinic configuration cannot serve protected data from bound volume anonymously.
- AC2: Readiness and normal protected entries fail generic503 while liveness remains available; correct OIDC/machine access succeeds.
- AC3: Unbound local mode remains usable; marker and canonical authority binding are both checked after reopen.

Normative acceptance, interfaces, error paths, concurrency/retry, migration/rollback, resource/redaction limits, observability and required test matrix: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md. Read constitution first.
