# #265 plan

## Production code (eval tooling only)

- **`lib/eval/timings.js` (new).** `createTimings({ env, write, now })` returns a recorder that is a no-op unless
  `VET_EVAL_TIMINGS=1`. `formatTiming(entry)` builds one NDJSON line from an allowlist (`stage` from a fixed set; numeric
  `index`, `of`, `ms`, `elapsedMs`, `seedMs`, `workerMs`, `workerLoadMs`) and drops everything else. `parseTimings(text)`
  reads back only well-formed timing lines and ignores any other stderr. `describeStage(entries)` gives a short label such
  as `case 17/36` for failure messages.
- **`scripts/eval.js`.** On the clinical path, record `modules-loaded`, `cases-loaded`, one `case` line for each case,
  `scored`, `report-written` and `done`.
- **`lib/eval/runner.js`.** `runCase` takes an optional `onTiming` callback and reports `seedMs`, `workerMs` and the worker's
  `workerLoadMs`.
- **`lib/eval/worker.js`.** Its result message also carries `loadMs` (`performance.now()` when the case message arrives). It
  is a number only and isn't written to the report.

## Test code

- **`test/helpers/evalReplay.js` (new).**
  - `replayBudget({ testTimeoutMs, cleanupMarginMs, overrideMs })` returns the child deadline. It throws unless that
    deadline is positive and below the test timeout minus the margin. `overrideMs` comes from `VET_EVAL_REPLAY_BUDGET_MS`
    and can only shrink the deadline.
  - `runReplay({ label, command, args, env, deadlineMs, reportFile, tmpDir, signal })` spawns the child detached in its own
    process group, with `TMPDIR` set to `tmpDir` and `VET_EVAL_TIMINGS=1`. It parses the stage lines as they arrive. On the
    deadline or an abort it kills the whole group with SIGKILL and rejects with `ReplayError` (`kind: 'timeout'`) naming the
    replay, the stage and the elapsed time. A non-zero exit or a signal rejects with `kind: 'exit'`. Every failure path
    removes `reportFile` and `tmpDir`.
- **`test/eval-replay.test.js`.** Case 29 runs both replays with `Promise.all` through `runReplay`, using the derived budget
  and a shared `NODE_COMPILE_CACHE`. It keeps `EVAL_MAX_CASES=''` and both `deepEqual` comparisons. A new end-to-end case
  runs that test in a child `node --test` with `VET_EVAL_REPLAY_BUDGET_MS=1500` and asserts the named failure and no
  leftovers.
- **`test/eval-replay-timing.test.js` (new).** The unit and integration tests.

## Risks

- `process.kill(-pid)` is POSIX-only. CI runs on Linux and development on macOS. On Windows the helper falls back to killing
  the child alone.
- Running the two replays concurrently doubles peak memory, to about two Node processes plus two workers. That's acceptable.
