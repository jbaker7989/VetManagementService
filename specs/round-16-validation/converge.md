# VetScribe round 16 independent validation

## Baseline

GitHub `main` and the local test checkout matched at `397714a920df3404a85d5dd68721f232e0079c53`. Codex used Node 24.20.0, the locked npm dependencies, a disposable PostgreSQL 16 container, synthetic data, and the repository's recorded model responses.

| Check on the baseline | Result |
| --- | --- |
| `npm test` with the disposable PostgreSQL service in `VET_PG_TEST_URL` | 1,810 passed, 0 failed, 0 skipped |
| `npm test` without `VET_PG_TEST_URL` while several suites were running | 1,675 passed, 43 skipped, 1 canceled by the 180-second replay deadline. Isolated rerun of `node --test test/eval-replay.test.js` passed all 4 tests. [#251](https://github.com/jbaker7989/VetManagementService/issues/251) |
| `npm run test:eval -- --replay` | 36 clinical cases, 100% capture and 100% safety |
| `npm run test:eval -- --suite rx --replay` | 24 Rx cases passed |
| `npm run test:browser` with installed Chrome | 63 passed |
| `npm run test:docker` | 29 passed |
| `npm run test:archive` with the isolated archive fixture | 16 passed and 1 PostgreSQL-only case skipped; run the integrated suite with `VET_PG_TEST_URL` |
| `node scripts/audit-gate.js` | Passed |
| `actionlint` and `git diff --check` | Passed |

## Baseline defects found during code review

| Finding | Independent evidence | GitHub issue |
| --- | --- | --- |
| Snapshot freshness counts a quarantined row | A real disposable SQLite authority held a usable snapshot 48 hours old and a quarantined row one minute old. The production collector returned 60 seconds. | [#248](https://github.com/jbaker7989/VetManagementService/issues/248) |
| Operational anomaly counters retain expired keys | The real logging factory with an instrumented in-memory map and an injected clock retained all 1,000 synthetic session keys after every window expired. | [#249](https://github.com/jbaker7989/VetManagementService/issues/249) |
| Legacy retention can diverge from import provenance | After the normal reader hashed a two-byte synthetic source, a four-byte edit was retained under its old size and digest. | [#250](https://github.com/jbaker7989/VetManagementService/issues/250) |
| Golden replay can time out under suite load | Two full runs reached the 180-second outer deadline. The isolated golden replay passed in approximately 31 seconds. | [#251](https://github.com/jbaker7989/VetManagementService/issues/251) |
| Hidden workflow error text can reach service logs | A synthetic storage error through the normal HTTP chat route reached stderr with the synthetic record value and the `io_error` reason. The streamed client error was generic. Verified after integrating #245. | [#252](https://github.com/jbaker7989/VetManagementService/issues/252) |

## Independent story checks

- #245, Claude commit `90211a8`. All 9 new tests failed on the pinned baseline. After integration, `node --test test/operational-log-*.test.js test/phase3.test.js test/mcp-approval.test.js` passed all 59 tests. The normal chat and intake processes and MCP service captured only the approved operational fields while the authorized workflow audit still recorded the events.

## Integrated branch checks

| Check on the integrated revision | Result |
| --- | --- |
| `VET_PG_TEST_URL=...` `npm test` | 1,911 passed, no failures, cancellations or skips |
| Clinical replay | 36 cases, 100% capture and safety |
| Rx replay | 24 cases passed |
| Browser, Docker and archive suites | See results recorded by Codex after completion |
