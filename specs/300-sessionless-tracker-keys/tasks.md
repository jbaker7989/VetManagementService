# Tasks and acceptance coverage

- [x] Reproduce the false alert on plan base `993d9ed` and inventory all current diagnostic callers.
- [x] AC1–AC3, unit tests in `test/audit-tracker-sessionless-unit.test.js`. Cover source and ID partitioning, same-pair alerts, anonymous and session buckets, delimiter and long IDs, and label and log privacy.
- [x] AC1–AC3, integration in `test/audit-tracker-sessionless-integration.test.js`. Feed the real public diagnostic entry point and serialize the log and metrics samples.
- [x] AC1–AC3, E2E in `test/audit-tracker-sessionless-e2e.test.js`. Inject the fixture callers into the real server's audit instance, verify emitted alert lines, and scrape the authenticated endpoint.
- [x] Commit the red tests and evidence. Implement the key rule, run the targeted gates and record convergence.
