# Clarifications #15

Parent authorizes dependency-gated parallel implementation against committed contracts. Identity remains OIDC plus configured machine/system actors, one clinic per volume. Node24 is required. Local files are never claimed as independent immutable storage. Cycle-one scope has no retention approval dependency. Specific implementation questions go to coordinator; revise assumptions here before proceeding when they affect acceptance.

## Decisions taken during implementation
1. Authority: Node 24 `node:sqlite` (contract-preferred), file `vetscribe.sqlite` in the clinic data dir; no new npm dependency.
2. Events may carry `target`, `scope`, both (collection read names `{type}` plus scope), or neither (login/logout/denials), to match #16 `lib/httpAudit.js` (d0c15de).
3. Metadata allowlist (rejects, never silently drops): name lists `fields/filter/required`; counts `fieldCount,count,createdCount,updatedCount,rejectedCount,patientCount,visitCount,changeCount,totalCount,returnedCount,offset,nextOffset,recordCount,messageChars,contentChars,suppressedCount`; enums `source,collection,reason,trigger,method,format,decision`; `status` (100–599); `route` (path pattern, no query); containers `page`/`upload` one level deep.
4. `appendAuditEvent` idempotency: same `requestId` + `action` + identical content returns the committed event; different content conflicts (`REQUEST_CONFLICT`). Without `requestId` one is generated (no dedupe).
5. Mutation idempotency key = `requestId`, one key per mutation. A caller making several mutations in one HTTP request must derive per-mutation keys (integration gap with #16 upload confirm, see converge).
6. `getAuditHealth()` never throws: `{status:"ok"|"unavailable", schemaVersion, lastSequence, eventCount, clinicBound}`.
7. `listAuditEvents` default limit 1000, max 10000, `afterSequence` paging, optional `action`/`requestId` filters.
8. Actor clinic is checked against the bound clinic (`.clinic-id`, mirrored in DB meta). An unbound local volume accepts the actor's clinicId (keeps existing AUD-001 tests valid).
9. Legacy change logs are imported as `legacy` revisions; a malformed line fails migration closed (operator must repair; documented).
10. Error mapping: validation `AUDIT_INVALID` 400, clinic `AUDIT_CLINIC_MISMATCH` 403, `REQUEST_CONFLICT` 409, `STORAGE_UNAVAILABLE`/`STORAGE_BUSY`/`STORAGE_WRITE_FAILED` 503, legacy validation `LEGACY_INVALID` 503 with the generic validator message.
