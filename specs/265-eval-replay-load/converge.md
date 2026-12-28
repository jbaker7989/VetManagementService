# #265 converge

**Branch:** `r21/265-eval-replay-load` from `r21/plan` (6f03e56). Commits: the spec and reproduction, `test: red tests for #265`
(312c90a), then the implementation.

## Proven reproduction (r21/plan, `evidence/repro.log`)

1. `node specs/265-eval-replay-load/evidence/load-profile.mjs 80 220 &` (8 x cores CPU busy loops, load average about 150).
2. `node --test --test-name-pattern='CLI replays every golden case' test/eval-replay.test.js`
3. The result is `'test timed out after 180000ms'` and nothing else: no replay, stage or time. The test process ran on to 223 s, because
   the second child was still running.

With 160 busy loops (load average about 270), the first replay alone reached its 170 s `execFile` timeout. The output was
`signal: 'SIGTERM', stdout: ''`, a `lib/eval/worker.js` grandchild survived as an orphan, and its `vetscribe-eval-*` directory
stayed in `$TMPDIR`.

Cause: two sequential 170 s child deadlines inside a 180 s test, and each replay is 36 forked workers. Each worker spends
88 to 96% of its time starting up and loading modules, mostly `@earendil-works/pi-coding-agent` through `lib/tools.js`
(`evidence/characterize.log`).

## AC to test map

| AC | Unit | Integration | End-to-end | Evidence |
| --- | --- | --- | --- | --- |
| AC1 stage timings | `265 unit: timing lines keep only the allowlisted stage and numeric fields`; `265 unit: the parser reads back only timing lines and labels the last stage`; `265 unit: timings are silent unless VET_EVAL_TIMINGS=1` | `265 integration: the real replay CLI reports content-free stage timings only when asked` | `265 end-to-end: an exhausted replay budget fails case 29 with the replay and stage named and nothing left behind` (the stage label comes from the real CLI's timings) | `repro.log`, `characterize.log`, `clarify.md` |
| AC2 bounded, actionable | `265 unit: the child deadline sits below the test timeout minus the clean-up margin` | `265 integration: a child past its deadline is killed with its process group, named, and its files removed`; `265 integration: an aborted test kills the replay the same way`; `265 integration: a child that exits non-zero is reported as itself, not as a timeout`; `265 integration: a passing child resolves with its stdout and stage timings and keeps its report` | `265 end-to-end: an exhausted replay budget ...`; `29 end-to-end: CLI replays every golden case and emits deterministic scored reports` (concurrent, derived budget) | `mutation.log` |
| AC3 three levels | the four unit tests above | the six integration tests above | the two end-to-end tests above | `red.log`, `green.log` |
| AC4 normal and contention | | | `29 end-to-end: CLI replays every golden case ...`: no load, 15 s (it took about 31 s sequentially); 80 busy loops, 159 s, pass | `green.log`, `contention.log` |

## Evidence

- **Red** (`evidence/red.log`, on 312c90a): 3 of 6 fail, all because `lib/eval/timings.js` and `test/helpers/evalReplay.js` don't
  exist. The budget end-to-end test failed on its exit-code assertion. Its nested `node --test` also inherited
  `NODE_TEST_CONTEXT`, which the implementation commit strips, so in green it runs case 29 as a real child test run.
- **Green** (`evidence/green.log`): 14 of 14 pass. The targeted set (`evidence/gates.log`): 60 of 60 pass.
- **Contention** (`evidence/contention.log`): pass at 159 s under the profile that failed on the plan base.
- **Mutation** (`evidence/mutation.log`): when only the CLI child is killed, not its group, 2 of 2 group-kill tests fail.

## Unchanged

- The determinism comparison: both `deepEqual` checks of `cases` and `totals`, and every case (`EVAL_MAX_CASES=''`).
- Report content: `VET_EVAL_TIMINGS` only writes to stderr, and the integration test checks that the report is the same with and
  without it. No behaviour-digest input changed: `lib/eval/runner.js`, `lib/eval/worker.js` and `scripts/eval.js` are not in
  `clinicalBehaviorFiles()`, and `lib/tools.js` is untouched.

## Findings not fixed

| ID | Severity | Finding |
| --- | --- | --- |
| F1 | Important (for #251) | The margin under contention is thin: 159 s of 170 s at 8 x cores. At 16 x cores the test now fails, named and cleaned up, but it still fails. The remaining cost is about 240 ms of `@earendil-works/pi-coding-agent` import in each of the 72 per-case workers, which comes through `lib/tools.js`, a behaviour-digest input. Proposed: "Eval replay workers reload the agent SDK for every case". AC: replay start-up per case falls by half without changing the clinical behaviour digest, for example with a lazy `defineTool` import or a reused worker. |
| F2 | Nit | Outside this test, when `scripts/eval.js` gets SIGTERM (CI cancel, Ctrl-C from a wrapper) its per-case worker survives and the worker's `vetscribe-eval-*` temp directory (synthetic data) stays: `runCase`'s `finally` never runs. 27 such directories were already in this host's `$TMPDIR`. Proposed: "The eval CLI leaves its worker and temp directory behind on SIGTERM". |
| F3 | Nit | On Windows, `runReplay` falls back to killing the CLI child alone, because process groups are POSIX-only. CI and development are Linux and macOS. |
