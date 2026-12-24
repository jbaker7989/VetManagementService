# Implementation plan

Read constitution, issue and existing identity/readiness coverage. Extend the synthetic OIDC provider with claim overrides. Verify rejection and no session through real authorization-code callbacks; use valid-claim negative controls to prove the assertions detect acceptance without weakening production authentication.

Expose authenticated machine integration identity through existing /api/me, and validate it before scoped HTTP MCP startup writes a workflow run. Reuse existing URL/credential validation and bounded no-redirect HTTP requests. No new route. Keep read-only scoped MCP without HTTP settings available. Test the isolated validator, HTTP identity boundary and real stdio startup (matching/mismatched/failed API).

Route rxAdmin through httpAudit.record. Extend real HTTP/SQLite readiness matrices and legacy JSON fixtures. Reuse one bounded test-only retry helper for post-repair probes. Update setup/readiness/runbook docs. Run all required suites and five consecutive readiness e2e runs.

Clarify: the MCP token is opaque; remote authenticated /api/me is authoritative, so no replicated client registry is required. Startup fails closed when HTTP settings are present but the API is unavailable; local reads without HTTP settings remain usable. Checklist/analyze: all seven acceptance items map to tasks; synthetic temporary data only; no new routes or workflow changes; new unit, integration and e2e tests required. Converge records evidence and final checks.
