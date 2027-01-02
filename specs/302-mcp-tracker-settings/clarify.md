# #302 Clarifications

| Decision | Rationale |
| --- | --- |
| Use the shared `auditTrackerSettings` parser. | MCP inherits the same defaults, bounds, and strict decimal format as the web entry point. A window of 1 ms is invalid under the shared 100 ms minimum. |
| Report a refused start on stderr with `logError` and exit 1. | Use the reviewed name-and-bounds diagnostic from `InvalidIntegerSetting`, following the web startup and #279 conventions. |
| Sweep once per window using the existing `sweepTracker()` batch. | The shared minimum already constrains timer frequency. One process serves one stdio session, so normal idle state is small. A larger synthetic backlog drains across ticks. |
| Use a test preload and private IPC for counts. | The probe needs `NODE_ENV=test` and explicit preload with an IPC channel. The shipped server needs no additional endpoint or sweep logging. The probe supplies synthetic session IDs because a real process has one session. |
