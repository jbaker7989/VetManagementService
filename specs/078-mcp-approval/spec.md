# #78 MCP writes require staff approval

Issue: https://github.com/jbaker7989/VetManagementService/issues/78
Binding contract: round 3 section 1, K4.

1. Scoped upsert_patient/upsert_visit use the existing machine bearer credential to create proposals in the running web server; no direct fallback is allowed.
2. Pending changes appear with source integration in the staff queue. Approval saves, rejection and expiry do not. Prescriber and DEA rules remain enforced by the existing gate/store.
3. Machine-only POST /api/integrations/proposals validates tool/params with patientFields/visitFields and requires propose. GET /api/integrations/proposals/:id is creator-only (other callers receive 404). Outcomes survive at least gate timeout plus margin.
4. MCP enforces read for list/find, upload for bulk_intake, propose for upserts; denial is durable workflow evidence with reason permission_denied (coordinator clarified the plan's shorthand permission; msg_f53ea6ce8fbc).
5. Scoped bulk intake skips rows containing isActive, deathDate, medications or costs and reports them as needing a staff proposal. Compare keys using the same control-character removal, whitespace collapse and trimming as intake; inspect normalized root segments at every depth, including nested objects and arrays, for JSON and CSV input.
6. Unscoped upserts require VET_MCP_DIRECT_WRITES=true, with a development-only startup warning. API failure never falls back to direct writes.
