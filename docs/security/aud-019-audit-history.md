# AUD-019 tenant audit history and export

Issue [#19](https://github.com/jbaker7989/VetManagementService/issues/19). Implementation: `lib/auditHistory.js`. Routes are registered on the authenticated `/api` router, so the existing host, origin, OIDC, machine-credential and clinic-binding checks run first.

## Who may use it

| Principal | `/api/audit/history` | `/api/audit/export` |
|---|---|---|
| OIDC staff with role `admin` in the bound clinic | yes | yes |
| OIDC staff `veterinarian` or `staff` | 403 (recorded `audit_history_*` denied, reason `scope`) | 403 |
| Machine client with `audit-read` | yes | 403 (`request_guard`, reason `scope`) |
| Machine client with `audit-export` | 403 | yes |
| Machine client with any other scope (`read`, `contact`, ...) | 403 | 403 |
| Unsigned browser in a clinic deployment | 401 (existing OIDC boundary) | 401 |
| Local anonymous mode (no clinic) | 403 (recorded denial) | 403 |

There must be a clinic. A machine client in an unbound local install has no tenant, so it is refused. A request that carries both a staff session and a bearer credential is refused because its principal is ambiguous. The tenant always comes from the authenticated actor. Query parameters such as `clinicId`, `tenant` or `clinic` are rejected with a 400. `X-Clinic-Id` and other spoofed headers are ignored.

## Search: `GET /api/audit/history`

Query parameters, each given once: `from`, `to` (ISO 8601 UTC, inclusive), `action`, `recordId` (matches the target or any scope record ID), `actorId` (matches the executor, initiator or reviewer), `outcome` (`success|denied|failure`), `limit` (1–100, default 50) and `cursor`. Any other parameter, or a repeated one, gets a 400 with a fixed message. The message never echoes the input.

Pagination works over a snapshot:
- The first page fixes `upperWatermark`, the last committed sequence before this request's own audit event. Later pages stop at that watermark, so the request's own and later self-audit events never extend the pagination. A fresh search does see them.
- Results are ordered by ascending `sequence`. Sequence is the SQLite AUTOINCREMENT key, so equal timestamps still sort in a fixed order.
- A request scans at most 10,000 events, reading at most 1,000 per datastore call. A page that uses up its scan budget returns `complete:false` and a `nextCursor`, even if nothing matched. A page with fewer than `limit` rows is not the end of the history until `complete:true`.
- The cursor is base64url JSON `{v, p, w, f, c}`: version, last scanned sequence, watermark, filter fingerprint and clinic. It is checked against the caller's clinic, the current filters, `p <= w` and `w <= current last sequence`. Anything else gets a 400. The cursor carries no identity and grants no permission, because permission is checked on every request.

Response: `{ clinicId, items:[...], page:{ limit, returned, scannedCount, startAfterSequence, scannedThroughSequence, upperWatermark, complete, nextCursor } }`.

## Export: `GET /api/audit/export`

Takes the same filters plus `format=json|csv` (default `json`), `afterSequence` (exclusive, default 0) and `throughSequence` (inclusive, default the current last sequence, which must not be in the future). An export is all or nothing for its window. If finishing the window would mean scanning more than 10,000 events or returning more than 1,000, the export is refused with 413, safe guidance to narrow the filters or the sequence window, and no attachment. A partial or truncated export is never returned as a success.

The JSON export is `{clinicId, window, filters, complete:true, count, scannedCount, events}`. The CSV export uses CRLF line endings and quotes every cell. Any cell that starts with `=`, `+`, `-`, `@` (or their full-width forms), optionally after leading whitespace, or with a tab, CR or LF gets a `'` prefix so spreadsheets cannot run it as a formula. Both formats are sent with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.

## What an item shows

`sequence, eventId, timestamp, action, outcome, clinicId, clinicProvenance, provenance, schemaVersion, executor, initiator, reviewer, target, scope, requestId, causationId, runId, metadata`.
- `executor` is the event actor. `initiator` and `reviewer` are shown separately as `{attribution:"recorded", type, id, role}`. An absent link is `{attribution:"not_recorded"}`, and an unknown actor is `{attribution:"unknown", type:"unknown", ...}`. Nothing is inferred or backfilled.
- `provenance:"legacy"` marks a row that is not a schemaVersion 1 envelope. Its principals are shown as unknown and its unrecognized fields are dropped. `metadataOmitted:true` marks metadata that fails the closed allowlist.
- `clinicProvenance:"unbound_legacy"` marks a row on this bound volume that was written before the volume was bound, so it carries no clinic. Rows of any other clinic, such as those in a copied authority, are never returned. In integrated deployments, the #25 clinic guard opens the authority before the marker is written. A legacy JSON migration's `storage.migrate` event is therefore committed before binding and is shown as `unbound_legacy`, never relabelled with the clinic.
- `protectedRevisionRef` and protected before/after revisions are never returned. Metadata holds only the allowlisted field names, counts and codes.

## Evidence (self-audit)

Every successful search commits `audit_history_read`, and every successful export commits `audit_history_export`, before any byte is sent. Each event records:
- the trusted actor and request ID;
- scope: the disclosed event IDs (at most 100), `count` and `truncated`;
- metadata: `filter` (names only), `format`, `returnedCount`, and `page` progress: `offset` = start-after sequence, `nextOffset` = scanned-through sequence, `totalCount` = upper watermark, `recordCount` = events scanned. This reuses the existing allowlisted keys, so `lib/auditEvents.js` needs no change.

If the health or watermark read, the scan, or the evidence commit fails, the response is a generic 503 `{"error":"Service temporarily unavailable"}` with no history bytes and no attachment. A scan failure also tries to record an `audit_history_*` failure event. Invalid queries are recorded as `request_rejected` 400, and over-limit exports as `request_rejected` 413.

## Known limits

- The scan is sequence-ordered. A `from`/`to` filter narrows the results but not the number of events scanned, so on a long history a time-window search needs more cursor pages. The datastore port has no time index (no storage changes were made in this lane).
- Every request calls `getAuditHealth()` for the committed last sequence. That call runs SQLite `quick_check` and a write probe. During a write outage it waits for the finite busy timeout (5 s) before the generic 503.
- Cursors expire only by validation: they stay usable while the filters and clinic match. They are not signed. Tampering can only rewind or skip within history the caller is already authorized to read.
- Causal links (`runId`, `causationId`, initiator and reviewer) come from the events themselves. Full agent, MCP and background linkage arrives with #17. History shows those links once #17 writes them.
