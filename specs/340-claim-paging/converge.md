# Converge #340

The [live issue](https://github.com/jbaker7989/VetManagementService/issues/340), [spec](spec.md), [plan](plan.md), [tasks](tasks.md), [checklist](checklists/requirements.md), and [analysis](analyze.md) agree on all five acceptance criteria. The `speckit.converge` agent action reviewed the code and test evidence against that inventory using the Specify 1.0.13 core command template. The project has no installed Spec Kit workflow or extension hooks.

| Criterion | Checklist and tasks | Final assertion and outcome |
| --- | --- | --- |
| AC1 | CHK01–04, T1–T5 | After ten pages of 1,000 earlier rows, the next page exposed the due or expired job. A short capped page advanced and an empty page terminated the scan. |
| AC2 | CHK01–02, T1 | The unit test found row 10,001 ahead of a second eligible row, used one database decision time and made one reservation. Empty, exact-boundary and invalid-cursor controls passed. |
| AC3 | CHK03, T2 | Independent workers raced on each real adapter. The first worker won each queued and expired-running case, and the second returned false. A competing owner change waited for the scan and became eligible on the next invocation. The earlier 10,000 rows matched independent committed readback. |
| AC4 | CHK04, T3 | An OIDC-authenticated staff visit close followed by `runOnce()` produced one reviewable draft and one attempt at the same fixed clock. The authenticated staff responses and independent committed readback matched the final job and draft, and all 10,001 earlier rows were unchanged. |
| AC5 | CHK02–05, T1–T6 | Each claim requested 1,000 rows, advanced by sequence, and used one write transaction. On each adapter, a queued job produced one proposal and one successful attempt. Recovery produced one proposal, one audit of the expired attempt, and one successful retry audit. #261 paging and clinic switch admission, lease, recovery and authority regressions are recorded below. |

## Checkpoints

The branch `jbaker7989/remediation-340` was dispatched as a clean child at `87026260be40c646cbefa0ab0714e3fc517d3035` and based on the plan commit `a0219e537af959d9d4b8be30bc8cf96654fa99a0` before edits. Its prerequisite evidence tip is `9fd706e7b56f15c12a7b93d98a5a380bb13633a6`. The red checkpoint changed only the new tests and story artifacts.

| Checkpoint | Tested commit | Exit | Unit pass/fail | SQLite integration pass/fail | PostgreSQL integration pass/fail | SQLite E2E pass/fail | Skipped / cancelled |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Red](evidence/red.log) | `5a43fc882d6811cf40586f44cf23eeff1c5b5001` | 1 | 0 / 9 | 0 / 3 | 0 / 3 | 0 / 1 | 0 / 0 |
| [Green](evidence/green.log) | `576ccd5ab84e210fa0a71b5aabe9430d07641700` | 0 | 9 / 0 | 3 / 0 | 3 / 0 | 1 / 0 | 0 / 0 |
| [Refactor](evidence/refactor.log) | `bc4d1c5977d8dca887363b90c93f59ddace786fa` | 0 | 9 / 0 | 3 / 0 | 3 / 0 | 1 / 0 | 0 / 0 |

Red returned null in the capped unit probe. Both real workers returned false in each queue and expired-running race, leaving the target in its initial job state. The authenticated E2E returned false with zero drafts and zero attempt audits. Cursor and page-limit assertions also failed as expected. The final production and test tree was verified at the refactor checkpoint, and this evidence commit contains documentation only.

## Commands and runtime

The Node host was Darwin arm64. The runtime was Node 24.20.0, npm 12.1.0, node:sqlite 3.53.4 and PostgreSQL 16.15 in a disposable `postgres:16` container named `vet-remediation-340-pg` on Docker 29.10.2. The PostgreSQL test URL targeted that instance via localhost with an isolated schema and app role for each case. All model calls used fixtures.

```sh
gh issue view 340 --repo jbaker7989/VetManagementService --json number,state,title,body,labels,updatedAt,url
specify version
specify artifact list --json
specify workflow list
node --test test/remediation-340-{unit,integration,e2e}.test.js
node --test test/ma16-switch-paging-*.test.js test/ma16-switches-*.test.js test/ma16-ma15-integration.test.js test/ma15-{recovery,durable-triggers,durable-triggers-e2e}.test.js test/durable-state-*.test.js test/storage-contract.test.js test/postgres-authority.test.js
node --test test/storage-contract/clock-skew.test.js test/cycle2-lease.test.js test/agent-workflow-*.test.js test/ha09-provider-outage-*.test.js
git diff --check a0219e537af959d9d4b8be30bc8cf96654fa99a0 HEAD
```

The Spec Kit prerequisites script found this story's spec, plan and tasks via `SPECIFY_FEATURE_DIRECTORY` and `SPECIFY_FEATURE_NO_PERSIST=1`. Clarify used `--json --paths-only`. Checklist, analysis and converge used the story artifacts, with prerequisite verification via `--json --require-spec --require-tasks --include-tasks`.

## Additional regressions

All three regression runs tested `bc4d1c5977d8dca887363b90c93f59ddace786fa`.

| Run | Exit | Passed | Failed | Skipped | Cancelled |
| --- | ---: | ---: | ---: | ---: | ---: |
| [#261 paging and admission](evidence/261-paging.log) | 0 | 20 | 0 | 0 | 0 |
| [Queue, switch, recovery and authority regressions](evidence/regression.log) | 0 | 203 | 0 | 0 | 0 |
| [Clock, fencing, workflow and provider regressions](evidence/clock-and-workflow.log) | 0 | 50 | 0 | 0 | 0 |

The standalone #261 run used `node --test test/ma16-switch-paging-*.test.js` and included three unit tests, eight SQLite and eight PostgreSQL integration tests, and one SQLite E2E. Those 20 cases are also counted in the 203-test run. The story has no unresolved acceptance criteria. Integrated-candidate review and Linux release gates remain with the integration branch.
