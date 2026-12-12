# #24 Atomic multiprocess check-in assignment

Issue: https://github.com/jbaker7989/VetManagementService/issues/24

- AC1: Linearize open-visit selection/create/update in one authoritative transaction across processes.
- AC2: Retain assignment/clear validation and safe trusted audit/idempotency behavior.
- AC3: Concurrent normal HTTP requests yield one open visit with durable operation evidence across restart.

Normative detailed plan: docs/product/02-planning-and-alignment/cycle-3-audit-development-plan.md. This is unimplemented planning; no test execution or completion claim.
