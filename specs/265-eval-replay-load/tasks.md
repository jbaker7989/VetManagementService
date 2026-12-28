# #265 tasks

| ID | Task | AC | Level |
| --- | --- | --- | --- |
| T1 | Reproduce on `r21/plan` under the documented load profiles (`evidence/repro.log`) | AC1 | evidence |
| T2 | Characterise the stage costs (`evidence/characterize.log`, `clarify.md`) | AC1 | evidence |
| T3 | Unit: `formatTiming`, `parseTimings` and `describeStage` keep only allowlisted fields, ignore other stderr and label stages | AC1, AC3 | unit |
| T4 | Unit: `createTimings` is silent unless `VET_EVAL_TIMINGS=1` | AC1, AC3 | unit |
| T5 | Unit: `replayBudget` puts the child deadline below the test timeout minus the margin, the override only shrinks it, and invalid budgets throw | AC2, AC3 | unit |
| T6 | Integration: a fake child that writes stage lines and then sleeps past its deadline is killed with its grandchild; the error names the replay and stage; the report and tmp directory are removed | AC2, AC3 | integration |
| T7 | Integration: a fake child that exits non-zero is reported as an exit, not a timeout, and its files are removed | AC2, AC3 | integration |
| T8 | Integration: the real `scripts/eval.js --replay` with `VET_EVAL_TIMINGS=1` writes the stage lines with no case ids, and the report is unchanged | AC1, AC3 | integration |
| T9 | End-to-end: case 29 runs both replays concurrently within the derived budget and still compares the reports | AC2, AC4 | e2e |
| T10 | End-to-end: case 29 under `VET_EVAL_REPLAY_BUDGET_MS=1500` fails, names the replay and stage, and leaves no process or temporary directory | AC2, AC3 | e2e |
| T11 | Implement `lib/eval/timings.js`, the `scripts/eval.js`, `runner.js` and `worker.js` timing and `test/helpers/evalReplay.js` | AC1, AC2 | code |
| T12 | Contention scenario: case 29 under the 80 busy-loop profile passes (`evidence/contention.log`) | AC4 | evidence |
| T13 | Targeted gates (`evidence/gates.log`) | all | gate |
