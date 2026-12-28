# #265 clarify

Measured on a 10-core macOS host with Node v24.20.0 (`evidence/repro.log`, `evidence/characterize.log`, `evidence/contention.log`).

## Reproduction on r21/plan (6f03e56)

Load profile: `node specs/265-eval-replay-load/evidence/load-profile.mjs <hogs> <seconds>`, N bounded CPU busy loops, then
`node --test --test-name-pattern='CLI replays every golden case' test/eval-replay.test.js`.

| Profile | Result on the plan base |
| --- | --- |
| No load | passes; one replay takes about 14 s (user 13.6 s) |
| 80 busy loops (8 x cores, load average about 150) | `'test timed out after 180000ms'`, nothing else. The test process kept running until 223 s, because the second child was still alive after the parent timeout. This is the issue's mechanism. |
| 160 busy loops (16 x cores, load average about 270) | the first child alone reached its 170 s `execFile` timeout: `killed: true, signal: 'SIGTERM', stdout: ''`. Its `lib/eval/worker.js` grandchild survived as an orphan and its per-case `vetscribe-eval-*` directory stayed in `$TMPDIR`. |

The budget can't hold: two sequential 170 s child deadlines sum to 340 s inside a 180 s test, so the parent timeout, which
names nothing, normally fires first.

## Where the time goes (AC1)

One replay is CPU-bound: 36 cases, each in its own forked `lib/eval/worker.js`, about 380 ms each. About 300 ms of each case is
the worker loading its modules, and about 240 ms of that is `@earendil-works/pi-coding-agent`, which `lib/tools.js` imports for
`defineTool`. Seeding takes about 5 ms a case and the tool steps and scoring a few tens of ms. The test runs 72 such forks in
series, so its wall time scales directly with the host's CPU contention. Nothing blocks: the slow stage is per-case worker start-up.
The `VET_EVAL_TIMINGS=1` stage lines (`workerLoadMs` and `workerMs` for each case) show the same split.

## Decisions

1. **Concurrent replays (plan option a) and one budget (option b).** Both replays start together, each with the same deadline,
   which is the test timeout minus a 10 s clean-up margin. Each child gets its own process group, so a timeout kills the CLI
   and its forked workers.
2. **Option c, less duplicated work, is limited.** The large cost is in `lib/tools.js`'s import graph, a behaviour-digest input
   this story must not change. The children share a warm V8 compile cache (`NODE_COMPILE_CACHE` in the test's temporary
   directory). That's test-only and doesn't change behaviour.
3. **The test timeout stays at 180 s.** The fix makes it bounded and named, not unbounded.
4. **Diagnostics are opt-in and content-free.** `VET_EVAL_TIMINGS=1` lines carry a fixed stage name, case index and count, and
   milliseconds. Case ids are left out on purpose.
5. **Temporary files.** Each child's `TMPDIR` is a directory inside the test's own temporary directory. Every failure path
   removes the child's report and that directory, including the per-case `vetscribe-eval-*` directories of a killed worker.
6. **Test-only budget override.** `VET_EVAL_REPLAY_BUDGET_MS` shrinks the child deadline for the failure end-to-end test. It is
   read only by `test/helpers/evalReplay.js`.

## For round 22 (#251)

The golden clinical replay deadline in #251 is the same test. The shared cause, sequential child deadlines that sum past the
test timeout with no named stage, is fixed here. What's left for #251 is to verify on the Linux CI runner and to decide
whether a per-case worker pool or a lighter `lib/tools.js` import (a digest change) is wanted for very high load.
