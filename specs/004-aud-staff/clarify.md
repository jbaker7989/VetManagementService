# Clarifications #16

Parent authorizes dependency-gated parallel implementation against committed contracts. Identity remains OIDC plus configured machine/system actors, one clinic per volume. Node24 is required. Local files are never claimed as independent immutable storage. Cycle-one scope has no retention approval dependency. Specific implementation questions go to coordinator; revise assumptions here before proceeding when they affect acceptance.

## Implementation assumptions (to reconcile at #15 integration)
1. appendAuditEvent input shape: `{action, outcome, actor:{type,id,clinicId,role}, clinicId, target?:{type,id?}, scope?:{recordIds,count,truncated}, requestId?, causationId?, metadata?}`. Collection reads send BOTH `target:{type}` and `scope`. If #15 rejects `clinicId` or simultaneous target+scope, only `buildAuditInput` changes.
2. Metadata keys sent: route, method, source, reason, status, format, decision, fields, filter, required, totalCount, returnedCount, offset, nextOffset, recordCount, createdCount, updatedCount, rejectedCount, messageChars, contentChars, suppressedCount (+ containers page/upload). #15's allowlist must accept these or drop them silently; a hard rejection would fail closed (503) and surface in the real-boundary tests.
3. getAuditHealth: rejection, `ok:false`, `healthy:false` or a `status` other than ok/healthy/ready = unready.
4. Mutation context gains `requestId` (contract-listed field). causationId linking from approve decision into the transaction needs lib/approvalGate.js (outside ownership) — deferred.
5. Denials remain their original status codes when audit persistence fails (they disclose nothing); only disclosures, staff login and logout surface 503.
6. Collection reads are paged at 100 rows (contract maximum) rather than recording truncated scope. Follow-up (ownership extended to public/app.js): the UI follows all pages, so no existing record is hidden.
8. Follow-up (coordinator): denial evidence is never suppressed. Chosen mechanism: one durable append per covered denial, awaited per request (bounded per request; flood volume is an ingress concern). The earlier 60/minute window with suppressedCount was removed.
9. Request-rejection reasons use #15's closed vocabulary (verified against f09b0a4 lib/auditEvents.js): invalid, invalid_request, rate_limited, session, not_found; metadata.status carries the HTTP code.
10. Approval causation: the #16 review event already carries decision identity (approval_approve/approval_reject, target approval_action id, metadata.decision, reviewer, requestId) and commits before effect. Linking it as causationId into the store transaction requires lib/approvalGate.js and is #17 AC1 ("link ... proposal, human decision, and committed change with run and causation IDs").
7. Raw storage error text is no longer sent to HTTP clients (generic 500), per "never send raw errors".
