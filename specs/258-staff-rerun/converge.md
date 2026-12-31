# #258 converge

[Issue #258](https://github.com/jbaker7989/VetManagementService/issues/258) was open and unassigned when rechecked. The story starts from #257 at `2f8887c5d65d66a645d4c6cce8f16e89c7c9c449`. The tests-only checkpoint is `d417f138b4678090b432faae9ce8e33e4d20fda8`. Production and final tests are at `8018e90dce1c8b32836a2287d67ac3f655fcbaee`.

| Criterion | Evidence |
| --- | --- |
| AC1 | Fixed-clock scheduling preserves attempts and respects provider availability. On both databases and over authenticated HTTP, the worker replaces the prior pending draft before the original deadline. The real-store test changes the source record during the deferral and verifies that a later request after completion creates a different job. [Unit](../../test/ma15-durable-triggers.test.js), [integration](../../test/ma15-recovery.test.js), [HTTP](../../test/ma15-durable-triggers-e2e.test.js) |
| AC2 | Concurrent first clicks share one job on each database. A running job with outstanding audit evidence keeps its ID and persisted state past the freshness deadline. Pause and resume preserve the deferred deadline, and both clinic Off and global Off return `409`. An admin Off commit during the staff audit barrier leaves zero open jobs and zero successful request audits. Accepted clicks each retain one successful request event. [Integration](../../test/ma15-recovery.test.js), [HTTP](../../test/ma15-durable-triggers-e2e.test.js) |
| AC3 | One new unit, four new real-database runs and three new authenticated HTTP tests passed. The three regression blocks passed 224 tests, including the eight new cases, with zero skips. [Red](evidence/red.log), [green](evidence/green.log), [refactor and regressions](evidence/refactor.log) |

## Spec Kit checks

Spec Kit 1.0.13 supplied the clarify, checklist, analyze, and converge command templates. With `SPECIFY_FEATURE_DIRECTORY=specs/258-staff-rerun` and `SPECIFY_FEATURE_NO_PERSIST=1`, the packaged `check-prerequisites.sh --json --paths-only` and `check-prerequisites.sh --json --require-spec --require-tasks --include-tasks` exited 0. The checkout contains only the project constitution under `.specify`. The `check-prerequisites.sh --json --template checklist-template` command exited 0 in a temporary Spec Kit project with the packaged template and story artifacts.

Clarify resolved request ordering, audit counts, running jobs, and the boundary for a later Re-run in the [spec](spec.md). The [requirements checklist](checklists/requirements.md) checks that those rules have measurable outcomes. Analyze found each criterion covered by the [plan](plan.md) and [tasks](tasks.md), with all three constitution-required test levels identified before production edits. Converge checked the transaction path, existing response contract, running-job guard, and evidence for every acceptance criterion. The task list required no additional convergence tasks.

The current-main feature divergence and integrated Round 2 validation remain with the coordinator. Story tests used local authorities, a local OIDC fixture, and scripted model calls.

## Overlapping Re-run verification

The isolated Orca child branch `jbaker7989/issue-258-concurrent-rerun` started at `452267fd4e5f215afbf53f709e36ab46cf4a8d6f`. Tests-only checkpoint `96c9e73861130948d82fe75b89a6704345945481` reproduced the open AC2 defect. The two POSTs reached the store's writer entry point before the first could commit. The first advanced the backed-off job and the worker committed its draft before the second crossed the barrier. Both POSTs returned `202` with different IDs. The real SQLite and PostgreSQL integration cases likewise returned two IDs. The unit case at that checkpoint failed because the receipt functions were pending. [Integration issue comment](https://github.com/jbaker7989/VetManagementService/issues/258#issuecomment-8243368054)

### Design and coverage

- **AC1** The first accepted request still makes eligible backed-off work due, preserves running claims and attempt evidence, and reaches the ordinary worker and review queue. The existing provider deferral fixture advances two seconds before the deliberate second click, with its original deferral still in the future.
- **AC2** The staff endpoint correlates requests using the verified sign-in, actor, clinic, visit, and agent. It records a short-lived receipt in the same transaction as the effective switch check, job admission, and audit. The fixed two-second window uses the handler's ingress time for matching, so a duplicate can get the original ID after the worker finishes or the writer is delayed. Each accepted HTTP request keeps its own audit request ID. Receipts live for 62 seconds, and a handler delayed for 60 seconds before the writer returns `503`. The scope is a fingerprint, and the opaque staff cookie is excluded from durable rows and audits.
- **AC3** The unit case tests each component of the scope and the exclusive window boundary. The integration runs use two real authority connections and execute the normal worker between writes. The HTTP E2E drives the OIDC-authenticated route, advances its test clock across the expiry while the duplicate waits, verifies one job and draft and two audits, then proves a later deliberate click and a different actor can each create a fresh job.

### Execution

Darwin arm64 used Node `24.20.0`, npm `12.1.0`, SQLite `3.53.4`, Git `2.56.1`, Docker client and server `29.10.2`, and Spec Kit `1.0.13`. The disposable `postgres:16` service reported PostgreSQL `16.15` and TLS enabled with the repository's CI settings. PostgreSQL-bound tests used `VET_PG_TEST_URL` pointed at that loopback service. Model calls were scripted and test data was synthetic.

| Check | Tested SHA | Pass / fail / cancelled / skipped | Exit |
| --- | --- | ---: | ---: |
| Red | `96c9e73861130948d82fe75b89a6704345945481` | 0 / 4 / 0 / 0 | 1 |
| Initial implementation | `bffb5622539ba9bc3c1abfa846a21936117fce0b` | 3 / 1 / 0 / 0 | 1 |
| Green after fixture correction | `80b6c6ec94ea348ada43be34dfeb4715b28036ce` | 4 / 0 / 0 / 0 | 0 |
| Refactor, #258 backoff, MA-15, switch and autonomy regressions | `80b6c6e` | 136 / 0 / 0 / 0 | 0 |
| #340 and #341 focused suites | `80b6c6e` | 38 / 0 / 0 / 0 | 0 |
| PostgreSQL migration order, compatibility, and SQLite import | `80b6c6e` | 20 / 0 / 0 / 0 | 0 |
| Separate known #340 clock fixture | `80b6c6e` | 5 / 1 / 0 / 0 | 1 |

The initial implementation already returned the same ID on both authorities and over HTTP. The first green attempt exposed an overbroad E2E history assertion that included the unrelated skipped bill-draft run. The corrected assertion selects the visit-summary agent. Two optional serial runs without forced exit were stopped after test-file processes remained open after reporting results. They recorded 23 passes and 12 cancellations and 32 passes and 10 cancellations, respectively, with zero assertion failures or skips. The complete regression pass uses Node's `--test-force-exit` flag.

Raw logs with expanded command arguments and the response IDs are in `/tmp/vet-258-rerun-evidence/`. The completed commands were

```sh
node --test --test-concurrency=1 \
  --test-name-pattern='overlapping authenticated Re-runs|overlapping Re-runs reuse|a Re-run receipt covers' \
  test/ma15-{durable-triggers-e2e,recovery,durable-triggers}.test.js
node --test --test-force-exit --test-concurrency=1 \
  test/ma15-{durable-triggers,recovery,durable-triggers-e2e}.test.js \
  test/ma16-{ma15-integration,switch-paging-unit,switch-paging-integration,switch-paging-e2e,switches-unit,switches-integration,switches-e2e,switches-teardown}.test.js \
  test/ma-autonomy{,-e2e}.test.js
node --test --test-concurrency=1 test/remediation-{340,341}-{unit,integration,e2e}.test.js
node --test --test-concurrency=1 test/pg-migration-order.test.js test/ha06-migration-integration.test.js \
  test/migrate-sqlite-to-pg-{unit,integration,e2e}.test.js
node --test test/ha02-db-clock-unit.test.js
git diff --check 452267fd4e5f215afbf53f709e36ab46cf4a8d6f HEAD
```

### Spec Kit and open concerns

Clarify resolved the trusted request identity, the finite deadline, and the meaning of a later request. Checklist verified those requirements and the disabled-agent precedence. Analyze matched all three levels to AC2 and AC3 before the implementation. Converge checked AC1 scheduling, AC2 receipt and switch semantics, and AC3 coverage against the final code and task list. The Spec Kit prerequisite commands passed for the feature directory. Checklist template resolution used a temporary Spec Kit project because the repository contains the constitution and no project-local templates.

The known #340 HA-02 test double still provides a paged row without `seq`, so its clock unit test fails at the page cursor guard. The 38 requested #340/#341 focused cases pass. Migration 012 is additive and leaves the reader floor unchanged. Every staff API replica serving this endpoint needs the new code to provide the receipt guarantee during a rollout. A mixed-version staff API deployment was outside this local run. The issue remains open and the commits are local.
