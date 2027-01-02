# Tasks and acceptance coverage

- [x] Reproduce #299 on `993d9ed`.
- [x] AC1–AC3, controlled-clock unit tests in `test/audit-tracker-cap-unit.test.js`. Check interleaving at cap 1, expiry, least recent alert, oldest touch, and bounded selection.
- [x] AC1 and AC3, integration in `test/audit-tracker-eviction-integration.test.js`. Interleave real chat tool diagnostics against a temporary store.
- [x] AC1 and AC3, E2E in `test/audit-tracker-eviction-e2e.test.js`. Spawn the application, cross both thresholds over HTTP, check both operational alerts and scrape the aggregate gauge.
- [x] Commit red tests and TAP evidence. Implement and update operator docs. Run targeted gates and record convergence.
