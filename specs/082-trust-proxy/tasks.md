# Tasks and acceptance mapping

- [x] Read constitution, complete plan and issue.
- [x] Failing-first end-to-end regression: two real OIDC staff share one socket address but have distinct chat/upload buckets (AC3).
- [x] Unit: custom key callback, expiry/Retry-After, strict trust parser (AC1/AC3).
- [x] Integration: forwarded headers and audit IPs across Express + real SQLite (AC1/AC4).
- [x] End-to-end: authenticated machine buckets, namespaces and anonymous fallback (AC3).
- [x] Implement trust parsing, limiter wiring, nginx headers and operator documentation (AC1–4).
- [x] Full tests, both eval replay suites, Docker availability/rehearsal, converge and one local coauthored commit.

Failing-first command: `node --test test/trust-proxy.test.js` (Node 24.20.0), before implementation: **11 tests, 2 passed, 9 failed, 0 skipped/cancelled**. First regression: the second real OIDC staff caller received **429 instead of 200** for chat after the first exhausted its bucket. Machine isolation and custom key callback likewise received 429 instead of 200. TRUST_PROXY parser import was absent, invalid app configuration did not throw, all three trusted-forwarding audit checks returned `127.0.0.1` instead of `198.51.100.7`, and nginx lacked the forwarded headers. Unset/untrusted proxy checks passed as the baseline. Full synthetic output retained in `evidence/red.log`.

Additional failing-first compatibility regression: `node --test --test-name-pattern='zero-prefix' test/trust-proxy.test.js` failed 1/1 because Express's proxy-addr dependency rejects valid `0.0.0.0/0` (`invalid range on address`). Normalize `/0` to equivalent `/1` pairs before passing the validated configuration to Express; this preserves the plan's CIDR grammar. See `evidence/zero-prefix-red.log`.

Final focused command: `node --test test/trust-proxy.test.js`: **12/12 passed**, zero failed/skipped/cancelled. Coverage is two unit tests, seven integration tests, two end-to-end tests and one deployment configuration test. Authenticated checks also change the forwarded IP and supply fake body identities to verify the bucket stays bound to the authenticated actor/client.

The initial full run overlapped the additional compatibility test development and reported 968 passed, 1 failed, 1 existing todo (970 tests). The failure was the new test incorrectly assuming an IPv6-only range trusts native IPv4; the fixture now checks each address family and both /1 halves separately. The final full run supersedes that intermediate run.

Second full run: 970 tests, 968 passed, 1 failed, 1 existing todo, 0 cancelled/skipped. Existing approval-security test's 8 ms deadline expired before `gate.list` under concurrent load (`rejected.id` undefined); the isolated regression passed 1/1 and this test passed in the initial full run. Final npm test reruns after Docker/eval completion with no related changes. Final Docker 19/19, general replay 36/36 and Rx replay 24/24 passed on the completed implementation.

Final completion gate: `npm test -- --test-concurrency=4` passed (970 tests, 969 passed, 0 failed/cancelled/skipped, 1 existing #131 todo; 87.06 s). Default-concurrency reruns encountered existing timing failures under host load above 400; only the runner concurrency changed, with no test edits or weakened assertions. Both recorded eval suites and Docker rehearsal passed as listed above and in converge.md; cached diff whitespace check is clean. No UI/storage gate applies; no scope deviation or unfinished implementation.
