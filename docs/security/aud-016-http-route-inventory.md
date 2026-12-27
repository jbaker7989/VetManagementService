# #16 HTTP route inventory and durable disclosure audit

Source of truth in code: `ROUTE_INVENTORY` in `lib/httpAudit.js`. `test/http-audit-unit.test.js` fails if `server.js` registers a route that the inventory does not list (local and OIDC modes).

## Durable audit rules

- Events go through `dataStore.appendAuditEvent` (the #15 durable boundary). The server awaits the commit **before** it sends protected bytes. If the append fails or the store has no durable audit interface, the route returns `503 {"error":"Service temporarily unavailable"}` with `Cache-Control: no-store` and no protected data.
- The actor and clinic come only from trusted server context: the verified OIDC staff session, a registered machine client, or the explicit local `anonymous` actor (`{type:"anonymous", id:null, clinicId:null|<clinic>, role:null}`). Request headers, query strings and bodies never set the actor or clinic. Each append first re-verifies the clinic volume binding.
- Every request gets a server-generated UUID `requestId`. Mutation routes pass it to the store transaction in the mutation context.
- Inputs are allowlisted by `buildAuditInput`. The actor is reduced to `type`, `id`, `clinicId` and `role`. The target is reduced to `type` and a safe `id`. Metadata keys follow a fixed allowlist of field names, counts, enums and route templates, checked recursively (bounded depth) under `page` and `upload` containers. Credentials, contact values, prompts, messages, uploaded content, note bodies and raw errors are never recorded.
- Disclosure scope is the **actually returned** rows: `{recordIds, count, truncated}` with at most 100 IDs. Collection reads return at most 100 rows per request. `X-Total-Count` gives the total and `X-Next-Offset` the next `?offset=`. An invalid `offset` is a recorded 400 rejection that discloses nothing. A structured upload that would match more than 100 existing patients is refused with a recorded 413.
- The browser UI (`public/paging.js` `collectPages`) follows every advertised `X-Next-Offset` for patients, visits, the veterinarian roster and the review queue, so it shows every existing record. Each page is its own durable disclosure. A failed page, a non-advancing offset, more than 1000 pages, or fewer rows than `X-Total-Count` is an error, never a silently shorter list.
- Failed reads do not record success. Storage read errors return a generic 500 and a best-effort `failure` event.
- Denial events are awaited and never turn a denial into access. If the append fails, the denial response is still returned and a safe diagnostic line is logged.
- **Every covered denial is its own durable event.** Nothing is sampled, suppressed or aggregated in memory. Resources stay bounded per request: one allowlisted, size-bounded append, awaited before the refusal goes out, so a flooding client is paced by the datastore's finite busy timeout. Volume control belongs at ingress (proxy rate limits), not in the evidence.
- Refused API requests are recorded as `request_rejected` (outcome `denied`, `metadata.reason`, `metadata.status`) before the unchanged refusal is sent. They use #15's closed reason vocabulary, and `status` tells cases apart: `invalid`/400 (malformed JSON, bad query or body, unparseable upload), `invalid_request`/415 (unsupported media type), `invalid_request`/413 (body over 1 MB, message too long, upload matches too many patients), `session`/403 (`SESSION_UNAVAILABLE`), `rate_limited`/429 (`Retry-After` kept) and `not_found`/404 (unknown pending intake, unknown `/api/*` route). `ROUTE_INVENTORY[].rejections` lists the `reason:status` pairs per route. Before the actor middleware runs, the actor is the trusted transport identity: a registered machine client or anonymous.
- A contact lookup for an unknown patient (404) records `patient_contact_read` outcome `failure` with `reason: not_found`, the target ID and no scope.
- Upload confirm commits each row with its own deterministic operation ID, `<requestId>:row-<n>`, with the HTTP request ID as `causationId`. #15's per-request idempotency then dedupes a same-row retry and rejects a changed operation, and no row after the first hits a false request conflict.
- Mutation success is recorded once, by the store transaction. HTTP adds only staff-review decisions and failure outcomes, linked by `requestId`.
- The diagnostic `createAudit` stdout logger still receives `api_activity` lines, but it is not evidence. The MCP stdio protocol is unchanged (#17). There is no history or export endpoint yet (#19).

## Inventory

API denial paths (all `/api/*`): `request_guard` (403: host, origin, headers or machine scope), `machine_authentication` (401: unknown bearer), `api_access` (401: no staff session in OIDC mode), `request_rejected` (the reasons above; `ROUTE_INVENTORY[].rejections` lists them per route), and clinic storage binding unavailable (503, no clinic data). Express answers unknown non-API paths from static files or a 404; they serve no clinic data.

| Method | Path | Auth | Machine scopes | Class | Durable audit actions |
|---|---|---|---|---|---|
| GET | /livez | probe | – | none (process only) | request_guard on host denial |
| GET | /health, /readyz | probe | – | none; 503 unless storage, clinic binding and audit health are ready | request_guard |
| GET | /auth/login | oidc | – | auth redirect | request_guard |
| GET | /auth/callback | oidc | – | auth | `staff_login` success (session issued only after commit, otherwise 503), `oidc_callback` denied |
| GET | / | oidc | – | redirect to login or static UI | request_guard |
| POST | /api/logout | api | – | auth | `staff_logout` (session always ends; 503 if the event cannot be written) |
| GET | /api/me | api (staff; anonymous local returns false) | – | capability summary, no record or identity data; no-store | denials only |
| POST | /api/session | api | chat, upload | session issue (no record data) | denials only |
| GET | /api/patients | api | read | disclosure, paged | `patient_list_read` scope = returned patient IDs |
| GET | /api/patients/:id/contact | api | contact | disclosure | `patient_contact_read` target patient, metadata `fields:["owner"]`; 404 records a failure outcome |
| GET | /api/visits | api | read | disclosure, paged, `patientId` filter | `visit_list_read` scope = returned visit IDs, `filter:["patientId"]` |
| GET | /api/veterinarians | api | read | disclosure, paged | `veterinarian_list_read` |
| POST | /api/patients/:id/assign-veterinarian | api | assignment | mutation | store transaction (success, with requestId); `visit_assignment` failure |
| POST | /api/chat | api | chat | agent turn may disclose | `agent_turn` (messageChars only) before the stream opens |
| GET | /api/actions | api | – (session) | disclosure, paged | `approval_queue_read` scope = action IDs |
| POST | /api/actions/:id/approve | api | – (session) | staff review | `approval_approve` before effect; store transaction carries the reviewer; failure outcome |
| POST | /api/actions/:id/reject | api | – (session) | staff review | `approval_reject` before effect (503 leaves the action pending); failure outcome |
| POST | /api/upload | api | upload | disclosure | `intake_preview` scope = matched existing patient IDs plus counts; free text: `agent_turn` (contentChars) |
| POST | /api/upload/confirm | api | upload | mutation | store transaction per row (`<requestId>:row-<n>`, causation = requestId); unknown pending intake is a `request_rejected` 404 |
| GET | /api/audit/history | api | audit-read (staff: admin only) | disclosure, sequence-cursor paged (#19) | `audit_history_read` scope = returned event IDs, `filter` names, `page` progress; denied `audit_history_read` for non-admin/anonymous |
| GET | /api/audit/export | api | audit-export (staff: admin only) | disclosure, JSON/CSV attachment (#19) | `audit_history_export` scope = exported event IDs (bounded to 100 + count), `format`; over-limit `request_rejected` 413 |
| GET | /api/agents | api | staff (no machine clients) | none: agent names and switch states | `request_guard` on denial |
| PUT | /api/agents/:id | api | staff admin (local user when no clinic is bound) | mutation, agent state `off`/`on`/`paused` with a closed-code reason (MA-16, #58); moves that agent's open jobs in the same transaction | `agent.switch` success or denied (`agentState`, `previousState`, `switchReason`, `count`), committed with the change; bad body `request_rejected` 400 |
| GET | /api/visits/:id/agent-runs | api | staff | disclosure, job statuses (MA-15) | `agent_runs_read` |
| POST | /api/visits/:id/agent-runs | api | staff | mutation, queues a draft (MA-15) | `agent.job_requested`; refusals `request_rejected` 404/409/429; a disabled agent (off, paused, kill switch, no runner) is 409 `agent disabled` (#58) |
| GET | /api/fee-schedule | api | staff | none: price list | `request_guard` on denial |
| ANY | /api/* (unregistered) | api | – | none | `request_rejected` 404 |

Static assets under `public/` contain no clinic records.

## Boundary with #17 (agent, MCP and workflow tracing)

#17's acceptance criteria are: link initiation, tool start and outcome, proposal, human decision and committed change with run and causation IDs; capture MCP tool outcomes; record background jobs. Only these items wait for it:

- **Per-tool disclosure inside an agent turn.** Tool calls (`list_patients`, `find_patient`, `list_visits`) run inside the pi agent session and the MCP server (`lib/tools.js`, `agent-home/mcp/server.js`), not at the HTTP boundary. #16 durably records each HTTP-initiated turn (`agent_turn`, with source and character count, before any streamed byte). The per-tool record scope and outcome are #17's "tool start and outcome".
- **Proposal → decision → committed change causation chain.** The #16 review event already identifies the decision fully: action `approval_approve` or `approval_reject`, target `{type:"approval_action", id:<action id>}`, `metadata.decision`, the verified reviewer actor, clinic and `requestId`. It is committed before the decision takes effect, and an approved change's store event carries the same reviewer. What is missing is a `causationId` from the review event into the store transaction. That needs `lib/approvalGate.js` to pass a context, which is exactly #17's linking criterion.
- **Background jobs** (scheduled backup `systemEvent`) remain diagnostic until #17.

Nothing else from #16's ACs is deferred.

## Known limits

- Collection paging is offset-based over the authority's ordered list. Records are only ever added or updated (never deleted), so offsets stay stable. A record added between page requests can make `X-Total-Count` grow, and the client then follows the extra page.
