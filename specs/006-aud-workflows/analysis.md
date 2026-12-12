# Analyze #17

## Pre-implementation findings
1. **MCP stdout pollution (bug).** `commitIntake` calls `console.log`, which corrupts MCP stdout. The real SDK client reports a JSON parse error. Reproduced RED, fixed by `agent-home/mcp/stdio.js`.
2. **MCP bound-volume bypass.** The MCP server bound only when VET_CLINIC_ID was set, so on a bound volume with config missing it served data anonymously. Reproduced RED; fixed by calling the pinned #25 guard before bind/read.
3. **Tracing gaps.**
   - MCP and agent tool calls produced only stderr/stdout diagnostics, with no durable scope.
   - Approved changes had no runId or decision causation.
   - Expiry, reject and cancel left no durable terminal.
   - Background snapshots were stdout-only.
4. **Expiry race.** The pending store prunes at the same TTL as the expiry timer. Internal settlement therefore also finds pruned actions, so an expiry can never hang a proposal.
5. **Interface constraints.** Existing callers rely on synchronous listing after `propose`, on synchronous `reject() === true`, and on the exact `saving failed: <message>` result. All are preserved. The phase-3 regex-extracted MCP `run()` wrapper is unchanged.

## Ownership notes
- `lib/httpAudit.js`: one-line `runId` pass-through (coordinate with #19, whose change there is inventory-only).
- Two existing tests in other lanes' files were updated to the pinned cycle-2 contract (see tasks.md).
- `lib/store.js` was not changed. `listAuditEvents({action, requestId})` suffices for recovery and delivery history.

## Dependency
`agent-home/mcp/server.js` statically imports `lib/clinicBindingGuard.js` from #25 (6faff2a). Until #25 is integrated, every MCP process in this lane fails with ERR_MODULE_NOT_FOUND. That is the true dependency; no stand-in is committed.
