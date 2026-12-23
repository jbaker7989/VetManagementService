# Tasks and acceptance mapping

- [x] Read constitution, plan, issue and authentication/queue code (AC1–6).
- [x] Failing-first stdio regression: default local upsert is refused (AC6).
- [x] Unit tests: scopes/configuration, sensitive intake rows, bounded polling (AC3–6).
- [x] Integration tests: pending medication proposal, approve/reject/expire, creator isolation, permissions/schema, prescriber policy (AC1–4).
- [x] End-to-end: real MCP stdio → HTTP → staff queue/decision → SQLite (AC1–2).
- [x] Implement, document setup, run focused and required full suites.
- [x] Converge and make one local coauthored commit, no push or PR.

Failing-first evidence: initial `node --test test/mcp-approval.test.js` ran nine
tests, all nine failed before implementation. The first reproduced an unapproved
local patient save (`isError` was absent instead of true). Scoped API-unreachable
also saved directly; permission/bulk checks were absent, propose was rejected by
the credential parser, and the opt-in startup warning was absent. Route tests
could not construct the app because the existing parser rejected propose.

Focused progression: 8/9 passed after implementation; the remaining fixture
needed the existing prescription-required quantity/owner/veterinarian fields.
After completing the fixture, combined focused tests passed 13/13 and extended
MCP/OIDC tests passed 15/15. Final coverage adds 16 tests (5 unit, 4 integration,
7 stdio end-to-end); the final full suite includes all 16. See converge.md for
final counts, transient failures, scope authorizations and operational decisions.

Review correction (AC5):

- [x] Add unit, real intake/SQLite integration and real MCP stdio regressions for
  leading/trailing whitespace, control characters, dotted roots and nested keys.
- [x] Run before implementation: 12 tests, 8 failed / 4 passed; JSON variants
  and CSV deathDate with a control character bypassed the raw-key filter.
- [x] Reuse intake's exported sanitizer; recursively match normalized key roots.
- [x] Run all required suites and amend the single local commit.
