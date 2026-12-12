# Plan #19

Follows the committed cycle 2 architecture and ownership contract.
- New `lib/auditHistory.js` holds the pure rules (query parsing, cursor, permission, filter matching, bounded scan, projection, CSV) and `registerAuditHistoryRoutes`, which takes the server's own trusted helpers (`get`, `record`, `recordDenial`, `eventFor`, `rejectRequest`, `unavailable`).
- `lib/requestGuard.js` adds only the `audit-read` and `audit-export` scope vocabulary.
- `server.js` adds only the import and the single registration call before the unknown-API fallback.
- `lib/httpAudit.js` adds only the two `ROUTE_INVENTORY` entries.
- Storage is unchanged: the lane uses only the existing `dataStore.listAuditEvents({afterSequence, limit, action})` (action pushed down) and `getAuditHealth()` (for `lastSequence`).
- Evidence metadata reuses the allowlisted keys `filter`, `format`, `returnedCount` and `page.{offset, nextOffset, totalCount, recordCount}`, so `lib/auditEvents.js` needs no change.

Development is against the #17 linkage contract: initiator, reviewer and runId already exist in the v1 envelope and are seeded through the real `mutatePatient` context. Integrated Done waits for #17 (integration order #25 → #17 → #19).

Tests come first (unit, real SQLite integration, OIDC normal-entry E2E): capture RED, implement, run focused GREEN, then run the full Node suite. The coordinator independently runs focused, full Node, Docker and browser suites, then a Claude review follows.
Rollback: remove the route registration. The feature writes only additive audit events and changes no stored data.
