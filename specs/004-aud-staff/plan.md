# Implementation plan #16

Read constitution and shared contract before implementation. Ownership: server.js, lib/audit.js, lib/staffOidc.js, lib/requestGuard.js, new HTTP disclosure helpers and HTTP tests. Dependency: #15 contract permits parallel development, but integrated verification and Done wait for #15.

1. Analyze existing behavior and map ACs to at least three new automated tests.
2. Write tests first and run expected RED; persist exact commands/results before implementation.
3. Implement only assigned production files and preserve public contracts.
4. Verify unit + real boundary integration + entry-point E2E and edge cases from cycle plan.
5. Record converge evidence and limitations; commit for integration, do not push or close issues.

Use rollback, retries, concurrency, redaction and bounded-resource requirements in cycle plan. Never mark a mocked audit sink as durable persistence evidence.
