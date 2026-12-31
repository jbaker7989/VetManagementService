# #251 converge

**Branch:** `r22/251-golden-replay-load` from `r22/plan` (8aeeea2). Commits: `test: red tests for #251` (c41354a), the fix
(26cd9b3), then this record.

## Proven reproduction (r22/plan, `evidence/repro.log`, `evidence/characterize.log`)

- `node specs/265-eval-replay-load/evidence/load-profile.mjs 160 230` (16 x cores), then case 29: `ReplayError: Eval replay
  "first" exceeded its 170000 ms deadline after 170466 ms; last stage: case 23/36`. Cleaned up, no leftover processes (#265 works).
- One CLI replay, per case (medians): 0 loops 386 ms a case, 327 ms of it worker load; 80 loops 3,930 / 3,737 ms; 160 loops
  7,403 / 7,075 ms. Worker start-up is 83 to 93% of case time; a single replay takes 242 s at 160 loops.
- Cause: 2,339 ES modules per worker (951 of them `@earendil-works/pi-coding-agent`, through `lib/tools.js`), loaded by 72
  workers one after another. The compile cache only cuts ~18% (resolution and linking dominate, not compilation).

## The fix

Pre-warmed, single-use workers (`lib/eval/workerPool.js`; `clarify.md` explains why reuse is ruled out and why not bundling).
Each case still has its own new process and temp directory; up to `VET_EVAL_PREWARM` (default 4) spares load while earlier
cases run. One compile cache per run in the system temp directory.

## AC to test map

| AC | Unit | Integration | End-to-end | Evidence |
| --- | --- | --- | --- | --- |
| AC1 characterize, bounded strategy | `251 unit: spares are topped up to the depth but never beyond the cases left`; `251 unit: prewarm depth defaults to 4, accepts 0 to 8 and refuses anything else`; `251 unit: timing lines carry workerBootMs` | `251 integration: pre-warmed cases each get a fresh worker and directory, and no state crosses cases` | `251 end-to-end: case 29 passes under the documented load profile (opt-in: VET_EVAL_LOAD_LOOPS)`; #265's `29 end-to-end` (deadlines unchanged: 180 s / 10 s / 170 s) | `repro.log`, `characterize.log`, `load.log` |
| AC2 coverage, safety, determinism, attribution, clean-up | `251 unit: the launcher hands out slots in order, replaces a spare that died before its case, and close removes the rest` | `251 integration: a worker killed mid-case is reported as worker_failed and its directory removed`; `251 integration: closing the launcher kills spare workers and removes their directories and the compile cache, never writing to the repository`; #265's group-kill tests (unchanged, green) | `251 end-to-end: the replay CLI hides worker start-up ...` (36 cases, PASS, scored cases and totals identical to a `VET_EVAL_PREWARM=0` run, nothing left in TMPDIR); `29 end-to-end` | `green.log`, `gates.log` |
| AC3 three levels | the four unit tests | the three integration tests | the two end-to-end tests | `red.log`, `green.log` |
| AC4 start-up halves, digest unchanged | `251 unit: timing lines carry workerBootMs` | `251 integration: pre-warmed cases each get ...` (a pre-warmed case waits less than its worker's boot) | `251 end-to-end: the replay CLI hides worker start-up ...` (median `workerLoadMs` <= half of `workerBootMs` and of the on-demand run's) | `characterize.log` (327 -> 5 ms at 0 loops; 7,075 -> 0 ms at 160), `digest.log` (same digest), mutation in `gates.log` |
| AC5 case 29 at 16 x cores | | | `251 end-to-end: case 29 passes under the documented load profile` with `VET_EVAL_LOAD_LOOPS=160` | `load.log`: 96 s, and 87 s on the committed head (base: fails at 170 s) |

## Evidence

- **Red** (`red.log`, c41354a): the pool test file fails (`lib/eval/workerPool.js` doesn't exist); the load test at 160 loops
  fails because case 29 fails at 170 s.
- **Green** (`green.log`): 8 of 8 pass, 1 opt-in skip. **Load** (`load.log`): case 29 8.5 s unloaded (about 15 s before),
  96 s and 87 s at 160 loops.
- **Characterization after** (`characterize.log`): one replay 6.6 s unloaded (15.3 s before), 54 s at 80 loops (152 s),
  88 s at 160 loops (242 s). With `VET_EVAL_PREWARM=0` it returns to 16.2 s and 357 ms `workerLoadMs`.
- **Gates** (`gates.log`): 13 targeted files, 77 tests, 76 pass, 1 opt-in skip, 0 fail. Audit gate: none. `git diff --check
  r22/plan...HEAD`: clean. Mutation: `DEFAULT_PREWARM = 0` turns 2 tests red (the default unit test and the AC4 end-to-end).
- **Digest** (`digest.log`): `clinicalBehaviorDigest()` is `de58dd64...9309` before and after; no changed file is a digest input.

## How to read AC4

`workerLoadMs` is still "the start-up this case waited for": for an on-demand fork that is the whole process start and load,
as before. With pre-warming it is usually 0. The CPU cost of start-up is not halved: `workerBootMs` (the worker's own start
and load) is unchanged apart from the compile cache, and it is reported next to `workerLoadMs` so this stays visible. The
replay is faster because start-up overlaps other cases' work and runs on several cores at once. Under heavy contention the
eval also gets a larger share of the CPU, because it has more runnable processes.

## Findings not fixed

| ID | Severity | Finding |
| --- | --- | --- |
| F1 | Nit (pre-existing, #265 F2) | When `scripts/eval.js` is killed by SIGTERM, the running case's `vetscribe-eval-*` directory (synthetic data) still stays behind. New with #251: the run's `vetscribe-eval-cache-*` directory stays too, and so can at most one empty directory created just before the kill. Spares now remove their own directories. Proposed: "The eval CLI cleans up its case worker, directories and compile cache on SIGTERM". |
| F2 | Nit | Pre-warming hides start-up; it does not remove it. Each case worker still spends about 330 ms of CPU loading 2,339 modules. Removing that needs a lighter import in `lib/tools.js` (a digest input, so it needs a new live clinical report) or a reused worker (which would mean changing the documented one-process-per-case isolation). Proposed: "Eval case workers load the full agent SDK for replay". |
| F3 | Nit | Up to 4 extra worker processes per replay (8 for case 29) load at the same time as the case that is running. On a small CI runner this briefly adds memory (about 100 MB per loading worker). `VET_EVAL_PREWARM` can lower it. |

## #329 convergence

The two-CPU CLI regression runs all 36 cases at depths 1 and 0. It checks which fork actually serves each case, preserves both start-up timing fields, compares scored cases and totals, and checks cleanup. The one-CPU check independently verifies that the controlled spare boots before its case and that its `workerLoadMs` is zero.

The new unit test requires a ready message before the gate resolves and verifies listener cleanup. The integration test parks a real worker before module loading, verifies it is parked, then exercises its readiness deadline and checks that the process and case directory are removed. The success-path CLI tests reuse #265's named 160-second subprocess deadline within the 170-second test timeout.

The red tests were committed in `b4cc137` before the harness change. In a disposable tree with spare creation disabled, the four-case CLI passed scoring at configured depth 1 and the regression failed at the missing early-spare readiness assertion. [Red evidence](evidence/329-red.log).

`clinicalBehaviorDigest()` was `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` before and after.

| Verification | Result |
| --- | --- |
| `node --test --test-concurrency=1 test/eval-worker-pool.test.js test/eval-prewarm-default-298-*.test.js test/eval-replay*.test.js test/eval-interrupt-cleanup.test.js test/eval-worker-bundle*.test.js` | 53 passed, one opt-in load test skipped. |
| Linux `node:24-slim` with Node 24.24.0 and `--cpuset-cpus=2` or `--cpuset-cpus=0-1`, `node --test --test-concurrency=1 test/eval-worker-pool.test.js` | 11 passed at each affinity. `os.availableParallelism()` reported 1 and 2, respectively. Both runs included the full 36-case warm and cold comparison. An earlier bind-mounted run hit startup deadlines. The passing runs used a container-local volume. |
| `npm run test:storage-guard` with a disposable TLS-enabled PostgreSQL 16 | 2,336 passed, 21 failed, 33 cancelled, one skipped under concurrent host load. The #329 tests and the 36-case #251 comparison passed. The storage write check passed. Failures elsewhere included eval, service deadline and storage contract checks. |
| PostgreSQL rerun with `node --test --test-concurrency=4 test/*.test.js` | The #329 tests and the 36-case comparison passed again. The rerun was stopped after those results and unrelated failures including a stalled #25 server fixture. |
| `git diff --check` | Passed. |

### Temp-directory cleanup review

The shared `runReplay()` runner overrides inherited `TMPDIR` when it builds the child environment. A direct probe with a conflicting inherited value confirmed that the child saw the fixture path. The replay spec now also sets `TMPDIR` explicitly alongside `TEMP` and `TMP`. The fork trace records the actual case and compile-cache paths, and the tests require every fork to put both under the directory checked for leftovers.

The strengthened four-case check failed before the artifact trace was added. In a disposable copy, deliberately redirecting the child's `TMPDIR` to the fixture's parent then failed the directory-ownership assertion after the replay scored successfully.

The focused eval command above passed 53 tests and skipped the opt-in load test after this change. The Linux worker-pool command passed all 11 tests on each CPU affinity with inherited `TMPDIR=/var/tmp`. Both Linux runs passed the 36-case warm and cold cleanup checks. `git diff --check` passed.
