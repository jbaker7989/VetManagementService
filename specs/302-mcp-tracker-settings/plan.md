# #302 Implementation plan

- Put tracker construction and sweep scheduling in `agent-home/mcp/audit.js`. Construct the tracker from `auditTrackerSettings(env)` and keep the JSON stderr sink. Set one unref'd interval with a delay of `windowMs` and call the shared `sweepTracker()` once per tick.
- In `agent-home/mcp/server.js`, handle `InvalidIntegerSetting` before identity verification or storage setup. Flush the timestamped stderr message and exit 1. Start the interval after the durable workflow starts and clear it on stdin close, shutdown signals, and lease fencing.
- Keep dependencies on `lib/audit.js` to its public settings, construction, and sweep functions. Both behaviour-digest input lists exclude these MCP files and `lib/audit.js`.
- Use SQLite in isolated temp directories for stdio tests. Use a fake clock for unit coverage and a test-only preload for process visibility. Run only the targeted files, audit gate, and diff check.
