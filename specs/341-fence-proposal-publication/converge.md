# speckit.converge

Compared the live issue, constitution, remediation plan, clarify answers, checklist, tasks, production diff and test results. The plan baseline is `a0219e537af959d9d4b8be30bc8cf96654fa99a0`, which contains candidate `995896e2cad641134b263c9e0e2dcca3c3d5d401` and prerequisite evidence tip `9fd706e7b56f15c12a7b93d98a5a380bb13633a6`. The clean child's branch is `fix/341-fence-proposal-publication`.

## Verification

Node v24.20.0, npm 12.1.0, SQLite 3.53.4 and Specify 1.0.13 on Darwin arm64. PostgreSQL 16.15 ran in the disposable `vet-remediation-341-pg` container, with a separate schema per test and independent store connections. `VET_PG_TEST_URL` pointed to the local fixture and `VET_PG_TEST_CONTAINER` named the container. Dependencies were installed with `npm ci`. The fixture used synthetic clinic records, local OIDC and scripted model results.

```sh
gh issue view 341 --repo jbaker7989/VetManagementService --json number,state,title,body,labels,updatedAt,url
specify version
specify artifact list --json
specify workflow list
specify artifact info command:speckit.clarify --json
specify artifact info command:speckit.checklist --json
specify artifact info command:speckit.analyze --json
specify artifact info command:speckit.converge --json
node --test test/remediation-341-{unit,integration,e2e}.test.js
node --test test/durable-state*.test.js test/agent-handoff-*.test.js test/ma15-*.test.js test/ma16-*.test.js test/ma-autonomy*.test.js test/ha04-replica-chat-*.test.js test/ha09-provider-outage-*.test.js test/approval-expiry-recovery-*.test.js test/agent-workflow-*.test.js test/cycle2-lease.test.js test/storage-contract/clock-skew.test.js
node --test --test-name-pattern='duplicate Re-run clicks during a backoff' test/ma15-durable-triggers-e2e.test.js
git diff --check a0219e537af959d9d4b8be30bc8cf96654fa99a0..HEAD
```

| Checkpoint | Code SHA | Exit | Unit | SQLite integration | PostgreSQL integration | SQLite E2E | Skips/cancellations |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [Red](evidence/red.log) | `df1881e33cb4f2afd33d863287df6a27a9e91ed1` | 1 | 1 passed, 5 failed | 7 failed | 8 failed | 1 failed | 0 / 0 |
| [Green](evidence/green.log) | `eb8896bc67f1878be499c402ca1d308c4674e825` | 0 | 6 passed | 7 passed | 8 passed | 1 passed | 0 / 0 |
| [Refactor](evidence/refactor.log) | `47b1dd84e6b741a76c120b8b580da6a932f6d26c` | 0 | 6 passed | 7 passed | 8 passed | 1 passed | 0 / 0 |
| [Final test tree](evidence/final.log) | `2e87e8b059e6056974c137ad685aa9d18cda8f05` | 0 | 6 passed | 7 passed | 8 passed | 1 passed | 0 / 0 |

The first red integration assertion on each datastore saw two durable drafts after A resumed. The staff queue also exposed two drafts. At the cancellation boundary the winner's pending row was taken and a cancellation event appeared. Later-stage failures exposed a stale marker update, an unlinked success audit and duplicate success events. The current/live unit control passed red.

The refactor's adjacent run observed one #258 fixture failure when the background worker finished the first Re-run before the second request reached the writer. The same failure reproduced in 3 of 16 trials on the plan baseline and 4 of 12 targeted trials on the refactor. The test now stops the worker after checking Pause, verifies the resume kept the backoff deadline, waits for both HTTP responses, and restarts the worker. The test-only correction passed 16 of 16 targeted trials. [Adjacent evidence](evidence/adjacent.log)

The first and final adjacent runs each passed all 284 tests with zero skips or cancellations and exit status 0. The intermediate refactor run passed 283 of 284 with zero skips or cancellations and exit status 1.

## Acceptance trace

| Live AC | Checklist and task | Final assertion |
| --- | --- | --- |
| AC1 | CHK1–CHK3, tasks 2–3 | The stale token, expired lease and mismatched job scope are refused. Both adapters reject stale publication under the writer. PostgreSQL rechecks the claim on both callbacks of a real 40001 retry. |
| AC2 | CHK2–CHK4, task 3 | Each independent read yields the single draft and creation event on the same job/run. The pending marker names that event. Both real writers serialize the held transaction, and the new claimant adopts the committed insert with one total model call. |
| AC3 | CHK1–CHK2, tasks 2–3 | After B finishes, A's cancellation, insert, event, marker, success audit and link are each refused with LEASE_FENCED. The committed snapshot stays identical. A drops its local run and approval handles. A committed attempt success is reused, including when takeover occurs before the job link. |
| AC4 | CHK1, task 2 | The isolated gate pauses after real session cancellation. One current/live control and five stale, expired or out-of-scope conditions check insert, event and callback counts. The audit and job-update barriers are exercised through both real adapters. |
| AC5 | CHK2–CHK4, task 3 | Seven SQLite and eight PostgreSQL cases validate takeover, audited adoption and writer serialization. A separate SQLite connection gets SQLITE_BUSY while A holds the writer. |
| AC6 | CHK5, task 4 | Authenticated approval closes the visit. A and B enter through `runOnce()`. The recorded staff queue and visit-run response compare equal before and after A resumes. |
| AC7 | CHK4–CHK5, tasks 3–5 | Existing #256 insert/event/marker and terminal recovery, #257 outage and acknowledgement recovery, #258 authorized Re-run, clinic switches and chat turn leases pass. The new E2E verifies a staff Re-run replaces the review queue entry after the original job settles. |

## Integration handoff

The successor should build on the job-publication identity passed through `approvalGate` to the capped insert, audit append and marker update. Worker cancellation takes the prior draft and records its terminal evidence in one writer transaction. A replacement insert follows as a separate transaction. #344 covers failure-atomic replacement across those operations. The wider publication gate still requires the mixed-version rollout review, a legacy proposal-worker drain, and the final integrated Linux CI run.
