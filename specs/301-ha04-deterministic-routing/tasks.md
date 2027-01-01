# Tasks

- [x] Reproduce the original six-attempt selection failure before fixture changes.
- [x] Unit (AC1). Verify validated session IDs, exactly one probe, mapping after a ring change, and rejection of failed or ambiguous routes in `test/ha04-nginx-host-route-unit.test.js`.
- [x] Integration (AC1, AC2). Use the real nginx proxy to verify explicit affinity with a competing cookie, unavailable upstreams, ring membership changes, and startup cleanup in `test/ha04-nginx-host-route-integration.test.js`.
- [x] E2E (AC1, AC2). Verify a normal browser session is homed before its first chat and exercise all original failover assertions in `test/ha04-replica-chat-e2e.test.js`.
- [x] Repeat the full E2E file 200 times with zero failures and run adjacent suites (AC3).
- [x] Audit the diff for assertion changes or retries.
- [x] Record the repeat-gate results in `converge.md` for the issue-specific PR.
