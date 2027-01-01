# #251 Golden clinical replay exceeds its outer timeout under suite load

**Issue:** [#251](https://github.com/jbaker7989/VetManagementService/issues/251) (P2, bug, tech-debt). **Round:** 22. **Base:** `r22/plan` (8aeeea2).
**Builds on:** round 21's #265 (concurrent replays under one derived budget, process-group kill and clean-up, `VET_EVAL_TIMINGS=1`).

## Story

As a developer, I want the golden clinical replay test to distinguish overloaded execution from incorrect scoring, so parallel
development and CI still give actionable results.

## Acceptance criteria (verbatim)

From the issue:

- **AC1.** Reproduce and characterize the timeout under controlled load, identifying time spent by each replay. Establish consistent parent and child deadlines or another bounded execution strategy that works under representative parallel test load.
- **AC2.** Preserve full fixture coverage, the safety checks and the comparison that verifies deterministic output. Attribute a timed-out child to the correct replay and clean up the child process and temporary artifacts on every failure path.
- **AC3.** Add unit coverage for any timing or runner decisions, integration coverage for timeout and child cleanup, and end-to-end coverage that runs the test suite under a documented load profile and verifies its report.

Added from round 21 validation V2 (comment on #251, adopted by the round 22 plan):

- **AC4.** Per-case worker start-up falls by at least half, measured as the median `workerLoadMs` from `VET_EVAL_TIMINGS=1`, without changing `clinicalBehaviorDigest()`.
- **AC5.** Case 29 passes at 16 busy loops per core within its budget.

## What #265 already meets (checked on r22/plan)

| AC | Already met by #265 | Left for #251 |
| --- | --- | --- |
| AC1 | Stage timings and a consistent budget (180 s test, 10 s margin, 170 s child deadline, both replays concurrent). | The budget does not hold at 16 x cores: reproduced in `evidence/repro.log`. |
| AC2 | Full fixtures, safety, determinism `deepEqual`; named replay and stage on timeout; process-group kill; temp removal. | Keep all of it, and extend clean-up to the new pre-warmed workers. |
| AC3 | Unit, integration and end-to-end tests for the budget and runner. | Tests for the new pool decisions, pool clean-up and the load profile run. |
| AC4 | - | All of it. |
| AC5 | - | All of it. |

## #329 small-host regression

[Issue #329](https://github.com/jbaker7989/VetManagementService/issues/329) follows #298's host-dependent default and round 25 finding V10. At one or two CPUs, a single spare may still be loading when the next case needs it. PR #345 already replaced the scheduler-sensitive median comparison with a fork-order check. The regression also needs to prove that an early fork can finish warming in time to serve its case with no start-up wait.

- **329-AC1.** #251's e2e pins its own pre-warm depth (for example `VET_EVAL_PREWARM=4`), or asserts a rule that holds at depth 1.
- **329-AC2.** The test passes on a host with 2 CPUs (emulated through `availableParallelism`).
- **Regression checks.** Cover one CPU as well. Compare all 36 scored cases and totals at explicit depths 1 and 0. At depth 1, prove the next worker was forked early, complete its controlled warm-up during the first case, and assert zero measured start-up wait in its own case. Preserve per-case boot and load timings, subprocess deadlines, cleanup and failure attribution.
