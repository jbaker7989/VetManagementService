# Clarifications

- The HTTP chat and intake callers in `server.js` always pass an issued session through `streamTurn`. The MCP stdio server always passes a per-connection UUID. The authenticated HTTP integration proposal route never calls `audit.toolCall`, so the current defect is latent on shipped routes.
- A present session identifier retains precedence. For sessionless calls, treat a nonempty source and a nonempty own string `actor.id` as the available caller identity. A call with only one of those values retains that value in its identity. Calls missing both share one anonymous window per kind because the tracker has no stable identity to distinguish those diagnostics, and the bucket still signals aggregate anonymous activity.
- Use private fixtures to feed two independently identified sessionless callers into the real audit pipeline. The end-to-end fixture attaches through a Node preload limited to the test server child and injects over its parent IPC channel. The real server renders the metrics and writes the operational lines.
- Proposed follow-up: Emit a tool diagnostic for accepted integration proposals.
