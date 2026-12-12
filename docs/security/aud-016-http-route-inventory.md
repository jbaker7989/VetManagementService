# #16 HTTP route inventory and durable disclosure audit

Source of truth in code: `ROUTE_INVENTORY` in `lib/httpAudit.js`. `test/http-audit-unit.test.js` fails if `server.js` registers a route that the inventory does not list (local and OIDC modes).

## Durable audit rules

- Events go through `dataStore.appendAuditEvent` (the #15 durable boundary). The server awaits the commit **before** it sends protected bytes. If the append fails or the store has no durable audit interface, the route returns `503 {"error":"Service temporarily unavailable"}` with `Cache-Control: no-store` and no protected data.
- The actor and clinic come only from trusted server context: the verified OIDC staff session, a registered machine client, or the explicit local `anonymous` actor (`{type:"anonymous", id:null, clinicId:null|<clinic>, role:null}`). Request headers, query strings and bodies never set the actor or clinic. Each append first re-verifies the clinic volume binding.
- Every request gets a server-generated UUID `requestId`. Mutation routes pass it to the store transaction in the mutation context.
- Inputs are allowlisted by `buildAuditInput`. The actor is reduced to `type`, `id`, `clinicId` and `role`. The target is reduced to `type` and a safe `id`. Metadata keys follow a fixed allowlist of field names, counts, enums and route templates, checked recursively (bounded depth) under `page` and `upload` containers. Credentials, contact values, prompts, messages, uploaded content, note bodies and raw errors are never recorded.
- Disclosure scope is the **actually returned** rows: `{recordIds, count, truncated}` with at most 100 IDs. Collection reads return at most 100 rows per request. `X-Total-Count` gives the total and `X-Next-Offset` the next `?offset=`. An invalid `offset` returns 400 without disclosing anything. A structured upload that would match more than 100 existing patients is refused with 413.
- Failed reads do not record success. Storage read errors return a generic 500 and a best-effort `failure` event.
- Denial events are awaited and never turn a denial into access. If the append fails, the denial response is still returned and a safe diagnostic line is logged. Durable denial writes are bounded to 60 per action per minute. The next written denial carries `metadata.suppressedCount`.
- Mutation success is recorded once, by the store transaction. HTTP adds only staff-review decisions and failure outcomes, linked by `requestId`.
- The diagnostic `createAudit` stdout logger still receives `api_activity` lines, but it is not evidence. The MCP stdio protocol is unchanged (#17). There is no history or export endpoint yet (#19).

## Inventory

API denial paths (all `/api/*`): `request_guard` (403: host, origin, headers or machine scope), `machine_authentication` (401: unknown bearer), `api_access` (401: no staff session in OIDC mode), clinic storage binding unavailable (503), and 415 for non-JSON writes (not audited).

| Method | Path | Auth | Machine scopes | Class | Durable audit actions |
|---|---|---|---|---|---|
| GET | /livez | probe | – | none (process only) | request_guard on host denial |
| GET | /health, /readyz | probe | – | none; 503 unless storage, clinic binding and audit health are ready | request_guard |
| GET | /auth/login | oidc | – | auth redirect | request_guard |
| GET | /auth/callback | oidc | – | auth | `staff_login` success (session issued only after commit, otherwise 503), `oidc_callback` denied |
| GET | / | oidc | – | redirect to login or static UI | request_guard |
| POST | /api/logout | api | – | auth | `staff_logout` (session always ends; 503 if the event cannot be written) |
| POST | /api/session | api | chat, upload | session issue (no record data) | denials only |
| GET | /api/patients | api | read | disclosure, paged | `patient_list_read` scope = returned patient IDs |
| GET | /api/patients/:id/contact | api | contact | disclosure | `patient_contact_read` target patient, metadata `fields:["owner"]` |
| GET | /api/visits | api | read | disclosure, paged, `patientId` filter | `visit_list_read` scope = returned visit IDs, `filter:["patientId"]` |
| GET | /api/veterinarians | api | read | disclosure, paged | `veterinarian_list_read` |
| POST | /api/patients/:id/assign-veterinarian | api | assignment | mutation | store transaction (success, with requestId); `visit_assignment` failure |
| POST | /api/chat | api | chat | agent turn may disclose | `agent_turn` (messageChars only) before the stream opens |
| GET | /api/actions | api | – (session) | disclosure, paged | `approval_queue_read` scope = action IDs |
| POST | /api/actions/:id/approve | api | – (session) | staff review | `approval_approve` before effect; store transaction carries the reviewer; failure outcome |
| POST | /api/actions/:id/reject | api | – (session) | staff review | `approval_reject` before effect (503 leaves the action pending); failure outcome |
| POST | /api/upload | api | upload | disclosure | `intake_preview` scope = matched existing patient IDs plus counts; free text: `agent_turn` (contentChars) |
| POST | /api/upload/confirm | api | upload | mutation | store transaction per row (with requestId) |

Static assets under `public/` contain no clinic records.

## Known limits

- The browser UI (`public/`) reads only the first page of `/api/patients` and `/api/visits`. Clinics with more than 100 rows need UI paging, which is outside #16's ownership.
- Tool reads inside an agent turn, and their per-record scope, are diagnostic `tool_call` lines today. Durable per-tool scope belongs with the agent/MCP lane (#17). `agent_turn` records the turn's intent before any streamed byte.
- `approval_approve` cannot carry a causation link into the store transaction without changing `lib/approvalGate.js`, which is outside this lane. The transaction records the reviewer.
- A failed `/api/patients/:id/contact` lookup (404) records nothing; no protected bytes are returned.
