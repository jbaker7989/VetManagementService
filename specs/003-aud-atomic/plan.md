# Implementation plan #15

Read constitution and shared contract before implementation. Ownership: lib/store.js, lib/backups.js, lib/jsonFile.js, new storage modules and lib/auditEvents.js, scripts/restore.js, storage tests. Dependency: #14 landed; transactional storage is part of this foundation.

1. Analyze existing behavior and map ACs to at least three new automated tests.
2. Write tests first and run expected RED; persist exact commands/results before implementation.
3. Implement only assigned production files and preserve public contracts.
4. Verify unit + real boundary integration + entry-point E2E and edge cases from cycle plan.
5. Record converge evidence and limitations; commit for integration, do not push or close issues.

Use rollback, retries, concurrency, redaction and bounded-resource requirements in cycle plan. Never mark a mocked audit sink as durable persistence evidence.
