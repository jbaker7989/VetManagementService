# #302 MCP tracker settings and idle sweep

The stdio MCP server starts with default audit tracker options even when operators set the same options for the web server. Expired windows also remain in memory when an MCP connection sits idle.

## Acceptance criteria (verbatim)

- **AC1.** The MCP server reads and validates the same `VET_AUDIT_*` settings as `server.js`, using the `lib/envConfig.js` conventions.
- **AC2.** Idle expired keys are swept on a bounded timer or on each call, and a test proves an idle MCP process ends with no expired keys.

## Reproduction

On `r28/plan` (`993d9ed`), the web server rejects `VET_AUDIT_TRACKER_MAX_KEYS=abc`. MCP initializes and serves a `list_patients` request with the same setting, then exits 0. With `VET_AUDIT_WINDOW_MS=100`, 40 stdio reads under distinct synthetic audit sessions create 40 keys. Advancing the audit clock 60,001 ms past even the default window and idling 450 ms leaves all 40 keys resident and zero expired evictions. See [baseline output](evidence/repro-before.log) and the [reproduction driver](evidence/repro.mjs), which uses the regression test's stdio harness and probe.
