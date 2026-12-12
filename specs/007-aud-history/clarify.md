# Clarify #19

Cycle 2 selects #17, #19 and #25 after the cycle 1 independent review. #25 outranks #24 because of the authentication bypass. Run and query identity are derived by the server, and local mode gets no history permission. No blocking ambiguity needed the coordinator. These are the decisions taken within the committed contract:
1. Permission: staff `admin` may both search and export. Machines need the exact scope: `audit-read` covers search only and `audit-export` covers export only, and neither implies the other. Tenant history needs a clinic, so an unbound machine or anonymous caller is refused. A staff session that also sends a bearer credential is refused because its principal is ambiguous.
2. Tenant selectors (`clinicId`, `clinic`, `tenant`, `tenantId` and any unknown parameter) are rejected with 400 rather than ignored. This is the plan's "ignore/deny" choice, and it makes spoof attempts visible in the audit record.
3. `actorId` matches the executor, initiator or reviewer, so the person who initiated a workflow can be found.
4. Rows on the bound volume with a null clinic predate binding (for example `storage.migrate`). They are shown and marked `unbound_legacy`. Rows of any other clinic are never shown.
5. An export covers a sequence window (`afterSequence`, `throughSequence`) rather than a cursor. That makes "complete or refused" well defined on long histories.
6. Evidence reuses the existing allowlisted metadata keys (documented mapping), because `lib/auditEvents.js` is outside this lane.
7. Cursors are unsigned. Integrity is enforced by validation, because the caller is already authorized for everything a tampered cursor could reach.
Archive retention (#18) stays unapproved and out of scope.
