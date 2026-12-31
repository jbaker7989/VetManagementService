# #256 Converge report

The [issue](https://github.com/jbaker7989/VetManagementService/issues/256) was open and unassigned at dispatch. The Round 1 plan is `docs/plans/bug-rounds-next-six.md` at `35e348c47a991964f2933e74384b622614f6f32e`. The owner worktree starts from `rounds-17-18-plan` at `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8`. It already incorporated the historical fix `da5398a6cf02304ccb3ca9cfbe967d74f09b6db3`.

## Acceptance criteria

| Criterion | Code and evidence |
| --- | --- |
| AC1 | The worker links the run to the job before drafting. `recoverDraft` matches session, job, event, agent and run. New triggered proposals use `draft.<runId>` as the proposal ID and audit request ID. A matching legacy pending row keeps its existing ID. Adoption repairs a missing event and can use the original proposal audit after staff has decided a new-format proposal. A durable success audit followed by a failed job update leaves a recoverable running job. |
| AC2 | SQLite and PostgreSQL connections start separate approval gates and workers. Tests stop before append, lose acknowledgement after append or proposal insertion, reject the append, and fail the drafted job write. Assertions inspect all proposal events, including after staff approval, and verify the original ID, event and run with no extra model call. |
| AC3 | The unit case exercises unrelated job, agent, event and run IDs. The E2E closes a visit through authenticated HTTP and runs both background workers through `startAgentWorker`, then reads the proposal and job back over HTTP. The stale holder resumes after recovery. The integration control without an existing draft verifies one new model call under a new run ID. Last-attempt adoption and switched-off adoption also pass. |

Test sources are [unit and fresh attempt](../../test/ma15-durable-triggers.test.js), [SQLite and PostgreSQL recovery](../../test/ma15-recovery.test.js), and [HTTP and background worker](../../test/ma15-durable-triggers-e2e.test.js).

## Verification

The code under test is `e9661d4b0995e66e8096ca04aed2f1cf1f07840c`. See [red](evidence/red.log), [green](evidence/green.log), and [focused regressions](evidence/refactor.log) for exact commands, base and test SHAs, exit codes and counts. The fixtures used Node v24.20.0, npm 12.1.0, SQLite and disposable PostgreSQL 16.15. Test dependencies came from the existing install with the same `package-lock.json` in both historical revisions and the candidate.

Spec Kit 1.0.13 supplied the clarify, checklist, analyze and converge command templates. The agent performed the artifact checks against the issue, plan and constitution. `check-prerequisites.sh --json --paths-only` and `--json --require-spec --require-tasks --include-tasks` resolved this issue's files with `SPECIFY_FEATURE_DIRECTORY=specs/256-proposal-recovery` and `SPECIFY_FEATURE_NO_PERSIST=1`. The repository lacked the installed checklist template, so the checklist prerequisites ran with the packaged template in a temporary Spec Kit project. [Requirements checklist](checklist.md)

The existing candidate passed the original crash case but dropped a draft on an append error. A durable success audit followed by an unsuccessful job update could also fall through to a fresh model call. Both behaviors failed before the fix. The story's code, test and evidence review found no remaining acceptance-criterion gaps on the candidate. Round integration and independent review remain with the coordinator.
