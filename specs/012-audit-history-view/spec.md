# #30 Audit history view
Admins signed in through OIDC can open history from every patient and visit. Other roles, integrations and anonymous users have no UI capabilities. Only existing redacted, clinic-scoped audit routes supply data. Filters cover UTC date range, action, actor ID, outcome and record ID; pages request 100 rows and follow opaque cursors. CSV and JSON use the existing export route and browser downloads. Errors show permission denial, unavailability and export refusal.

## Clarify
Decisions from the supplied plan: admin only; display only projectEvent output, including agent/workflow attribution. The API orders oldest first; preserve and label that order rather than changing existing routes. All visits, including closed visits, need entry points.

## Acceptance mapping
1. Patient/visit entry and event columns: browser history flow and static wiring.
2. Filters and paging: query unit tests, HTTP record paging and browser flow.
3. Staff authorization, tenant isolation and denial audit: HTTP capability matrix/tenant test and browser denial tests.
4. Sensitive read audit: HTTP record paging test.
5. Redaction: HTTP tenant/projection assertions and browser escaping.
6. Exports: browser CSV/JSON flow plus existing audit export integration suite.
7. Browser coverage: admin flow, foreign-record empty result, unauthorized role/403.
