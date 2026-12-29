# Converge #261

[Issue criteria](https://github.com/jbaker7989/VetManagementService/issues/261) matched the Round 1 plan when checked with `gh issue view 261 --repo jbaker7989/VetManagementService --json number,title,state,updatedAt,assignees,body,url`. The issue was open.

## Acceptance criteria

| AC | Implementation and evidence |
| --- | --- |
| AC1 | `store.setAgentState` selects live open rows using `eachStateRow` on the authority's sequence key. `switchPatch` holds queued/deferred work, cancels queued/deferred/held work, and preserves future retry deadlines on resume. Integration fixtures interleave agents and statuses, include an expired row, and verify the final owner and status. Late retry and deferral tests verify that an in-flight job follows the switch when returning to the queue. |
| AC2 | SQLite's `BEGIN IMMEDIATE` and PostgreSQL's authority writer lock serialize the clinic switch and the worker's `workflow.run_start` transaction. The latter checks the current claim and switch, persists the job's run ID, and appends the start event in one write. On both backends, an off commit before claim or across a reservation yields zero model invocations and zero starts. A start committed before off permits the root to finish and mark its draft. Recovery of already persisted proposals remains before fresh admission. |
| AC3 | The story suite runs 3 paging unit tests, 7 SQLite and 7 PostgreSQL integration tests, and 1 authenticated HTTP E2E with the background worker. The controlled cap is two integration rows and one E2E row per page. Adapter contract tests cover actual sequence and filters, while the HTTP test verifies both the disabled and enabled agents' outcomes. |
| AC4 | Measured nine live open rows across six reads of sizes `2, 2, 2, 2, 1, 0`, with a maximum requested page size of 1,000 and a strictly advancing cursor. The pause, resume, and off transaction audit counts are 3, 4, and 4. A second-page fault rolls back the switch, preceding job changes, and its audit. The race tests account for which rows are moved by the switch and which are settled by the worker. |

The clarify, checklist, analyze and converge reviews used the issue-scoped files and the Spec Kit CLI 1.0.13 command catalog. `specify artifact list --json` exposes the agent commands and `specify workflow list` reports no installed workflows. The cross-artifact review identified missing reservation, late-write, and post-admission coverage on the inherited candidate. Those cases now map to AC1–AC4 above and to the linked runs.

## Reproduction and test environment

Node `v24.20.0`, npm `12.1.0`, SQLite via `node:sqlite`, and a disposable PostgreSQL `16.15` container with TLS enabled. The test environment used a clean home and scripted providers. Its test connection URL is represented by `$VET_PG_TEST_URL` below.

The historical red run used an isolated archive of `5d0c721` with the five changed test files overlaid from `5f91340` and the same locked dependencies. The historical green run used an isolated archive of `5f91340`. The red checkpoint for the new admission and requeue tests is `176721082008a0c34444fe76dd67603e264c4dd3` over the integrated base `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8`. The tested fix is `852c9de7e09010ad7f68c4a5e1cd726c3e7b91be`.

Use the following test prefix for each command. Set `VET_PG_TEST_URL` to the disposable fixture and `VET_PG_TEST_CONTAINER=vet-261-owner-pg`.

```sh
run_tests() {
  env -i PATH="$PATH" HOME=/tmp/vet-261-evidence/clean-home \
    VET_PG_TEST_URL="$VET_PG_TEST_URL" VET_PG_TEST_CONTAINER=vet-261-owner-pg \
    node --test "$@"
}
```

```sh
# Historical red
run_tests test/ma16-switch-paging-unit.test.js test/ma16-switch-paging-integration.test.js \
  test/ma16-switch-paging-e2e.test.js test/storage-contract/*.test.js

# Historical red with both authority contracts registered
run_tests test/ma16-switch-paging-unit.test.js test/ma16-switch-paging-integration.test.js \
  test/ma16-switch-paging-e2e.test.js test/storage-contract/*.test.js test/postgres-authority.test.js

# Historical green
run_tests test/ma16-switch-paging-*.test.js test/storage-contract/*.test.js \
  test/postgres-authority.test.js test/ma16-switches-*.test.js test/ma-autonomy.test.js \
  test/ma-autonomy-e2e.test.js test/durable-state-*.test.js test/ha02-db-clock-unit.test.js

# Candidate red and green, same test files
run_tests test/ma16-switch-paging-unit.test.js test/ma16-switch-paging-integration.test.js \
  test/ma16-switch-paging-e2e.test.js

# Candidate focused matrix
run_tests test/ma16-switch-paging-unit.test.js test/ma16-switch-paging-integration.test.js \
  test/ma16-switch-paging-e2e.test.js test/ma16-switches-unit.test.js \
  test/ma16-switches-integration.test.js test/ma16-switches-e2e.test.js \
  test/ma16-switches-teardown.test.js test/ma16-ma15-integration.test.js \
  test/storage-contract.test.js test/postgres-authority.test.js test/durable-state-unit.test.js \
  test/durable-state-integration.test.js test/durable-state-replicas-e2e.test.js \
  test/ma15-durable-triggers.test.js test/ma15-recovery.test.js \
  test/ma15-durable-triggers-e2e.test.js test/ma-autonomy.test.js test/ma-autonomy-e2e.test.js \
  test/ha09-provider-outage-unit.test.js test/ha09-provider-outage-integration.test.js \
  test/ha09-provider-outage-e2e.test.js test/agent-handoff-unit.test.js \
  test/agent-handoff-integration.test.js test/agent-handoff-e2e.test.js

# Workflow audit, fencing, and database-clock regressions on the committed fix
run_tests test/agent-workflow-unit.test.js test/agent-workflow-integration.test.js \
  test/agent-workflow-e2e.test.js test/cycle2-lease.test.js test/storage-contract/clock-skew.test.js

git diff --check e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8 HEAD
```

| Run | Exit | Pass | Fail | Skip |
| --- | ---: | ---: | ---: | ---: |
| Historical red | 1 | 37 | 7 | 0 |
| Historical red with PostgreSQL authority contract | 1 | 80 | 8 | 0 |
| Historical green | 0 | 157 | 0 | 0 |
| Candidate red | 1 | 10 | 8 | 0 |
| Candidate green | 0 | 18 | 0 | 0 |
| Candidate focused matrix | 0 | 240 | 0 | 0 |
| Workflow audit, fencing and clock regressions | 0 | 28 | 0 | 0 |

See [red](evidence/red.log), [green](evidence/green.log) and [focused regression](evidence/refactor.log) for assertions and per-run details.
