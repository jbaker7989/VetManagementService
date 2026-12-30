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
