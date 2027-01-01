# Bug #344 convergence

## Scope

The requested `docs/plans/bug-remediation-rounds-21-22.md` is absent. The checked-in [five-blocker plan](../../docs/plans/bug-remediation-five-blockers.md) contains the matching #344 remediation. The feature branch starts at GitHub main `8a38a5cb3c1a2337380720f1bf13e85e6bf874c7`, which contains the #341 publication fence.

## Red evidence

The first reproduction, `node --test --test-name-pattern='replacement fault before insert' test/remediation-344-integration.test.js`, failed on SQLite and PostgreSQL. After a forced insert failure the prior staff queue was empty on each adapter. The red-only checkpoint is `5544334`. Follow-up red tests exposed a legacy draft being lost by the expiry sweep and an idempotent replay replacing the review content in memory.

## Spec Kit converge

- AC1, AC3 and AC4. The authority transaction gates the insert, event, marker and retirement on the same current lease. Faults before commit leave both the previous row and its evidence intact.
- AC2 and AC5. Recovery reads the original scoped run and its creation receipt. A healthy later trigger may replace a legacy row, and both jobs can settle with their own run and proposal linkage. Recovery and replay preserve the committed result.
- AC6. The authenticated close and Re-run exercise the normal worker and staff queue. Staff can decide the original proposal after a failed replacement and during retry. The replacement keeps the earlier staff decision terminal.
- AC7. Two-authority fixtures check abandoned-attempt debt, concurrent lease takeover, and idempotent job completion. The authenticated control checks clinic isolation. The #341 and #256 test fixtures were moved to the atomic boundary or explicitly seeded with legacy partial rows where the older boundary disappeared.

## Verification

Node 24.20.0, npm 12.1.0, SQLite from Node, and disposable PostgreSQL 16.15 with TLS enabled.

| Command | Result |
| --- | --- |
| `node --test --test-concurrency=1 test/remediation-34{1,4}-{unit,integration,e2e}.test.js` with PostgreSQL enabled | All 40 tests passed in the final isolated publication run, with zero skips, failures, or cancellations. |
| `node --test --test-concurrency=2 test/remediation-34{1,4}-{unit,integration,e2e}.test.js` with PostgreSQL enabled | All 22 #344 cases passed. One PostgreSQL #341 fixture was cancelled at its original 20-second timeout during host contention. With the fixture timeout aligned to the 60-second datastore regressions, all 18 #341 cases passed on the sequential rerun, including the real PostgreSQL serialization retry. |
| `node --test --test-concurrency=2 test/remediation-34{1,4}-{unit,integration,e2e}.test.js test/ma15-{recovery,durable-triggers,durable-triggers-e2e}.test.js test/ma16-ma15-integration.test.js test/approval-expiry-recovery-integration.test.js test/ha04-replica-chat-integration.test.js` with PostgreSQL enabled | 122 passed, one unrelated SQLite turn-lease assertion failed, and two PostgreSQL #344 fixtures timed out under shared load. The #256–#258, clinic switch and approval expiry cases passed. The two #344 cases passed in the focused publication run. |
| `npm run test:storage-guard` with PostgreSQL enabled and Node test concurrency limited to three | Stopped after 15 minutes with 729 passes, seven failures, one skip, and 241 cancellations. The full test gate remains open. The storage write check passed across 54,648 records. |
| Selected baseline tests in an archive of `origin/main`, with PostgreSQL enabled | Reproduced the full run's forced-drop PostgreSQL compatibility timeout and its short-lease delivery failure. The MCP heartbeat and SQLite turn-lease controls passed in isolation on the baseline. |
| `git diff --check` | Passed. |

The broad suite must be green before #344 is closed. [Draft pull request #352](https://github.com/jbaker7989/VetManagementService/pull/352) tracks the result.
