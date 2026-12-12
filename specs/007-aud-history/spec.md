# #19 Tenant-scoped audit history and export

Issue https://github.com/jbaker7989/VetManagementService/issues/19 (parent #13). Normative contract: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md (19-A/B/C). Read the constitution first. Behaviour reference: docs/security/aud-019-audit-history.md.

## User story
As authorized clinic staff, I want to search, reconstruct and export activity so I can answer questions about a record or workflow.

## Acceptance criteria
- **AC1 (19-A)**: Only tenant-scoped audit permission can search or export: a staff admin, or a machine client registered with the explicit `audit-read` / `audit-export` scope. Ordinary `read`, other staff roles, local anonymous users and unauthenticated callers are denied, and each denial is recorded. Search filters by time (`from`/`to`), action, record, actor and outcome. Pagination is deterministic (ascending sequence) over a snapshot fixed by an upper sequence watermark. The cursor is bound to the clinic, the filter fingerprint and the watermark, and never grants authority. Tenant selectors in the query are rejected, and spoofed headers are ignored.
- **AC2 (19-B)**: Each item shows executor, initiator and reviewer separately. Absent links are `not_recorded`. Unknown actors and legacy (non-v1) rows are marked explicitly. Rows written before the clinic was bound are marked `unbound_legacy`. Raw protected revisions, protected revision references and non-allowlisted values are never returned.
- **AC3 (19-C)**: A search or export commits its own `audit_history_read` / `audit_history_export` evidence (event IDs, counts, filter names) before any byte is sent. If capture fails, the response is a generic 503 with no bytes. A request scans at most 10,000 events, reading at most 1,000 per datastore call, and a page returns a progress cursor even with zero matches. An export holds at most 1,000 events and is refused whole (413, safe guidance) rather than truncated. CSV output is quoted and protected against formula injection. Rows from other clinics are never returned.

## Edge cases covered
Empty history; a history over 10,000 events; invalid filters, times, cursors, limits and repeated parameters; equal timestamps; interleaved self-audit writes; actor or record not found (empty pages); a repeated cursor; a cursor from another clinic or with different filters; body, header and query spoofing; admin versus veterinarian; machine `read` versus the audit scopes; a staff session plus a bearer credential; a capture outage; a storage read failure; foreign-clinic rows in a copied authority; legacy rows; a short final datastore read at a page boundary (regression).
