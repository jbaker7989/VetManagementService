# #16: Staff activity and sensitive access

Issue: https://github.com/jbaker7989/VetManagementService/issues/16

## Requirements and acceptance
- AC1: Inventory all protected routes, authentication and permission denials.
- AC2: Await durable disclosure evidence with actual bounded result scope before protected bytes; failure returns generic503.
- AC3: Metadata is allowlisted, secrets excluded and actor/clinic comes from verified identity.

The normative architecture, edge cases, recovery and identity boundaries are in docs/product/02-planning-and-alignment/cycle-1-audit-development-plan.md and three-cycle-shared-contract.md. Preserve OIDC and local/cloud portability. Three distinct new unit, real integration and normal-entry E2E tests are mandatory. No production completion claim before integrated gates and independent review.

## Functional requirements (derived)
- FR1 (AC1): `ROUTE_INVENTORY` (lib/httpAudit.js) lists every registered route with auth boundary, machine scopes, class, denial paths and durable audit actions; a unit test fails on any unlisted route. Human-readable copy: docs/security/aud-016-http-route-inventory.md.
- FR2 (AC2): protected reads (patients, contact, visits, veterinarians, approval queue, structured upload preview) commit `appendAuditEvent` with the actually returned record IDs before `res.json`; chat and free-text upload commit an `agent_turn` intent before the stream opens.
- FR3 (AC2): append failure or a store without the durable interface returns `503 {"error":"Service temporarily unavailable"}`, `Cache-Control: no-store`, no protected bytes; /readyz returns 503 when audit health fails; /livez unaffected.
- FR4 (AC2, limits): at most 100 rows per collection response (`X-Total-Count`, `X-Next-Offset`, bounded `?offset=`); scope never lists more than 100 IDs; uploads matching >100 existing patients refused (413).
- FR5 (AC3): actor = trusted `{type,id,clinicId,role}` from OIDC session, registered machine client or explicit anonymous local actor; clinic from that actor; request inputs ignored; each append re-verifies clinic binding.
- FR6 (AC3): metadata allowlist (names/counts/enums/route templates; recursive under fixed containers, bounded depth); no credentials, contacts, prompts, messages, upload content, notes or raw errors.
- FR7: authentication (staff_login/logout, oidc_callback), permission denials (request_guard incl. machine scope, machine_authentication, api_access) and every refused API request (request_rejected: invalid:400, invalid_request:415/413, session:403, rate_limited:429, not_found:404) are awaited, one durable event per covered denial (no sampling, suppression or in-memory aggregation); denial status unchanged on audit failure; no unhandled rejection.
- FR10 (AC1/AC2): contact lookups for unknown patients record a `patient_contact_read` failure (not_found, target ID, no scope).
- FR11 (AC2, no silent truncation): the browser UI follows every advertised `X-Next-Offset` page for patients, visits, roster and review queue; malformed, failed, non-advancing, excessive (>1000 pages) or short paging is an error, never a shorter list.
- FR12: upload confirm commits row n with operation ID `<requestId>:row-<n>` and causationId = the HTTP request (or a supplied parent), so #15 idempotency dedupes retries and rejects changed operations without conflicting on later rows.
- FR8: no duplicate mutation success events; mutation routes pass the HTTP requestId to the store transaction; HTTP records review decisions (approve/reject before effect) and failure outcomes.
- FR9: preserve OIDC, machine scopes, local anonymous mode and diagnostic createAudit APIs; no history/export endpoint (#19); MCP untouched (#17).
