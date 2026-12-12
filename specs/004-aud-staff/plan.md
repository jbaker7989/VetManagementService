# Implementation plan #16

Read constitution and shared contract before implementation. Ownership: server.js, lib/audit.js, lib/staffOidc.js, lib/requestGuard.js, new HTTP disclosure helpers and HTTP tests. Dependency: #15 contract permits parallel development, but integrated verification and Done wait for #15.

1. Analyze existing behavior and map ACs to at least three new automated tests.
2. Write tests first and run expected RED; persist exact commands/results before implementation.
3. Implement only assigned production files and preserve public contracts.
4. Verify unit + real boundary integration + entry-point E2E and edge cases from cycle plan.
5. Record converge evidence and limitations; commit for integration, do not push or close issues.

Use rollback, retries, concurrency, redaction and bounded-resource requirements in cycle plan. Never mark a mocked audit sink as durable persistence evidence.

## Design (as implemented)
- New `lib/httpAudit.js`: `buildAuditInput` / `sanitizeMetadata` / `boundedScope` / `pageOf` (pure, unit-tested); `createHttpAudit({dataStore, diagnostics, beforeAppend})` returning `record` (resolves committed event or null, never rejects) and `recordDenial` (per-action window bound); `ROUTE_INVENTORY`.
- `server.js`: per-request UUID `res.locals.requestId`; `disclose`/`sendPage` helpers commit scope then send; `unavailable` generic 503; readiness requires `appendAuditEvent` + `getAuditHealth`; generic 500 for storage errors; route changes per spec FR2–FR8.
- `lib/requestGuard.js`: optional `recordDenial`; guard middleware async and awaits the denial event with a reason enum; falls back to diagnostic `audit.activity` when not provided.
- `lib/staffOidc.js`: optional `record`/`recordDenial`; session issued only after durable `staff_login`; logout always ends session, 503 if its event cannot be written; denials awaited.
- `lib/audit.js` unchanged (diagnostic API preserved; `record` forwards to `audit.activity` after a durable commit).
- #15 interface consumed exactly: `appendAuditEvent(input)`, `listAuditEvents()`, `getAuditHealth()`. Input fields used: action, outcome, actor, clinicId, target, scope{recordIds,count,truncated}, requestId, causationId (unused so far), metadata.

## Rollback
Revert the #16 commit: routes return to non-awaited stdout diagnostics. No data migration is involved; durable events already written by #15's store remain.
