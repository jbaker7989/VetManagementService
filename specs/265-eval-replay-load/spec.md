# #265 The eval-replay end-to-end test exceeds its timeout under high host load

**Issue:** [#265](https://github.com/jbaker7989/VetManagementService/issues/265) (P1, 3 points)
**Branch:** `r21/265-eval-replay-load`, from `r21/plan` (6f03e56)
**Area:** `test/eval-replay.test.js` and the replay timing of `scripts/eval.js`

## Problem

`test/eval-replay.test.js` case "29 end-to-end" runs two full CLI replays one after the other through `execFile`. Each child
has a 170-second timeout inside a 180-second test timeout. Under heavy host load the test fails. When that happens, the
output doesn't say which replay or which stage was slow, and a cancelled child can leave its process and temporary files
behind.

## Acceptance criteria (verbatim from the issue)

- **AC1.** Identify the slow or blocked stage under contention and add stage-level timing diagnostics.
- **AC2.** Ensure the test remains bounded and produces actionable failure output under constrained CI or developer-machine load.
- **AC3.** Add unit, integration and end-to-end regression coverage as required by the project constitution.
- **AC4.** Confirm the normal and contention scenarios pass.

## Requirements derived from the round 21 plan

- **R1 (AC1).** `scripts/eval.js --replay` writes NDJSON stage timings to stderr only when `VET_EVAL_TIMINGS=1`. Each line
  carries only a fixed stage name, numeric indices and milliseconds: no case ids, content or values.
- **R2 (AC2).** The parent test derives one budget: every child deadline is below the test timeout by a clean-up margin, so
  the runner's own deadline always fires first with a named error.
- **R3 (AC2).** On a timeout, the failure names the replay (first or second), the last stage it reached and the elapsed
  time. The child's whole process group is killed, and its report and temporary directories are removed, on every failure
  path. A child that exits non-zero is reported as that, not as a timeout.
- **R4 (AC2).** The two replays run concurrently, so the wall time is the maximum of the two and not their sum.
- **R5.** The determinism comparison stays, and no case is skipped (`EVAL_MAX_CASES=''`).
- **R6 (AC4).** The test passes with no load and under the documented load profile.
