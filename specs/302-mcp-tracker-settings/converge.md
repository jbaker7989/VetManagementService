# #302 Convergence

Branch `r28/302-mcp-tracker-settings` from `r28/plan` (`993d9ed`), with the fix in `89ddac0`.

On the plan base, `server.js` refused `VET_AUDIT_TRACKER_MAX_KEYS=abc` and exited 1. MCP accepted the setting, served `list_patients`, and exited 0. With a requested 100 ms window, MCP kept all 40 synthetic session keys after the probe advanced the audit clock beyond the 60-second default and left the child idle. [Baseline evidence](evidence/repro-before.log)

MCP now validates settings before starting its workflow or creating its store. It sweeps one bounded batch per configured window via `audit.sweepTracker()` and cancels the unref'd interval on stdin close, signals, and lease fencing. The process test advances only the audit clock and uses real timer ticks. It verifies that at the 100 ms expiry boundary, the tracker drains from 36 keys to zero across ticks without further tool calls.

| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 settings parity | `test/mcp-audit-tracker-unit.test.js` checks defaults, blanks, and configured settings against the web parser | `test/mcp-audit-tracker-integration.test.js` checks invalid values and actual cap eviction | `test/mcp-audit-tracker-e2e.test.js` checks exit 1 with one reviewed line for each invalid setting and verifies the valid cap in a running MCP child |
| AC2 idle expiry | `test/mcp-audit-tracker-unit.test.js` checks one sweep per unref'd tick and cancellation | `test/mcp-audit-tracker-integration.test.js` checks the exact expiry boundary and bounded batches in the real tracker | `test/mcp-audit-tracker-e2e.test.js` observes zero keys after idling, then exit 0 on stdin close |

## Evidence and scope

- Red commit `9b7f967` recorded six failures. Both process tests reproduced the symptoms. The four unit and integration tests identified the missing MCP helper. [Red run](evidence/red.log)
- All six new tests passed after the fix. The targeted regression run passed 197 of 197 tests, and the separate production storage MCP case passed 1 of 1. The dependency audit and diff check passed. [Green run](evidence/green.log) · [Gate commands and counts](evidence/gates.log)
- Production changes are limited to `agent-home/mcp/audit.js` and `agent-home/mcp/server.js`. Outside that area, the branch adds `test/mcp-audit-tracker-{unit,integration,e2e}.test.js`, `test/helpers/mcp-audit-tracker-{child,probe}.js` and this story's `specs/302-mcp-tracker-settings/` artifacts. The clinical and Rx behaviour-digest lists exclude both runtime files.
- No new unresolved findings. The known key-cap eviction and sessionless pooling defects are P2 findings already assigned to #299 and #300. Round integration and independent validation remain with the coordinator and validator.
