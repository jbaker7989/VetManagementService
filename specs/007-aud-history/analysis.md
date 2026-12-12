# Analyze #19

Pre-implementation analysis, made against the source at 204a2d2:
- **Storage contract.** `listAuditEvents({afterSequence, limit<=10000, action, requestId})` returns events in sequence order, with action pushdown. `getAuditHealth()` returns `{status, lastSequence}`. Together they are enough for watermark pagination, so no storage edit is needed.
- **Sequence ordering.** Sequences come from SQLite AUTOINCREMENT, and a trigger forbids deleting audit events, so sequence order is stable and gap-tolerant.
- **Metadata on the evidence events.** These go through two allowlists, `httpAudit.sanitizeMetadata` and `auditEvents.validateMetadata`. New keys would have needed an `auditEvents.js` change, which is not owned here, so progress uses the existing `page.{offset,nextOffset,totalCount,recordCount}` keys.
- **Actor scopes.** `httpAudit.trustedActor` drops `scopes`, so the durable machine actor is `{type,id,clinicId,role}`. Scope evidence comes from the route inventory and the scope denial events.
- **Route registration.** Routes go on the authenticated `api` router before the 404 fallback. `allowMachine` enforces machine scopes. `res.locals.actor` comes from verified OIDC or the registered machine identity, never from the request.
- **Inventory regression.** The cycle 1 inventory test pins the list of disclosure routes. It is updated to include the two new routes, the only edit to an existing test.

Conflicts found: none with #25, which owns `store.js` and the binding guard. With #17, `server.js` import lines are adjacent and the coordinator resolves them during integration; there is no semantic overlap.

Post-implementation: one defect turned up during GREEN. A short datastore read that a page cut off at its match limit was treated as the end of history, so the last page was falsely reported complete. A failing unit regression reproduced it (evidence/red-short-read-regression.log), and it was then fixed. Every AC has named tests (tasks.md).
