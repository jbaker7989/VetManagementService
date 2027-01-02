# Tasks and acceptance checklist

- [x] Reproduce the long SQLite import on `r30/plan`; capture the failing operation.
- [x] AC1 unit in `test/import-lock-busy-wait-309-unit.test.js`: two busy attempts then success, permanent busy until the deadline, and a distinct storage error escaping on the first attempt.
- [x] AC3 unit in the same file: a simulated clock jump past expiry during a write preserves the owner and fence at commit and rollback while respecting the transaction outcome.
- [x] AC2 and AC3 integration in `test/import-lock-busy-wait-309-integration.test.js`: hold one real SQLite import beyond the busy timeout, verify the contender's outcome and the committed lease, and verify exactly one retained copy.
- [x] AC1 and AC2 end to end in `test/import-lock-busy-wait-309-e2e.test.js`: two npm commands emit the expected closed lines and exit codes when the holder has a live write.
- [x] Commit failing tests, implement the retry and the renewal, then verify targeted gates and documentation.
