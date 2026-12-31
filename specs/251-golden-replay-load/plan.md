# #251 plan

## Design

- **`lib/eval/workerPool.js` (new).** `prewarmDepth({ env })` reads `VET_EVAL_PREWARM` (default 4, integer 0 to 8, otherwise a
  configuration error). `sparesToStart({ depth, remaining, spares })` is the pure top-up decision.
  `createCaseLauncher({ depth, total, spawn, options })` hands out single-use slots in order: `take()` returns a pre-warmed
  slot when one is waiting (or forks one on demand) and tops the spares up to `min(depth, cases left)`. A spare that died
  before it was given a case ran nothing, so it is discarded (its directory removed) and replaced by a fresh fork once; a
  second failure is reported. `close()` kills every unused spare and removes its directory and the run's compile cache.
- **Slot.** `mkdtemp(vetscribe-eval-*)` (plus the synthetic home), then `fork(worker.js)` with exactly the environment
  `runCase` used before for that directory, plus `NODE_COMPILE_CACHE` pointing at a per-run `vetscribe-eval-cache-*`
  directory in `os.tmpdir()` unless the caller already set one. Never inside the repository.
- **`lib/eval/worker.js`.** After its static imports it sends `{ ready: 1, bootMs }`. A spare whose parent disconnects before
  a case arrives exits. Case handling is unchanged.
- **`lib/eval/runner.js`.** `runCase` takes a slot from `options.launcher` (or a one-off depth-0 launcher), seeds the slot's
  directory, sends the case, and always kills the worker and removes the directory. A worker that exits mid-case is
  reported as `worker_failed`, as before; never retried, never dropped. Timings gain `workerBootMs`.
- **`scripts/eval.js`.** One launcher per clinical run (`total` = number of cases), closed in `finally`.
- **`lib/eval/timings.js`.** `workerBootMs` joins the numeric allowlist.

## Tests (TDD, red first)

| Level | File | Test |
| --- | --- | --- |
| Unit | `test/eval-worker-pool.test.js` | `251 unit: prewarm depth defaults to 4, accepts 0 to 8 and refuses anything else` |
| Unit | same | `251 unit: spares are topped up to the depth but never beyond the cases left` |
| Unit | same | `251 unit: the launcher hands out slots in order, replaces a spare that died before its case, and close removes the rest` |
| Unit | same | `251 unit: timing lines carry workerBootMs` |
| Integration | same | `251 integration: pre-warmed cases each get a fresh worker and directory, and no state crosses cases` |
| Integration | same | `251 integration: a worker killed mid-case is reported as worker_failed and its directory removed` |
| Integration | same | `251 integration: closing the launcher kills spare workers and removes their directories and the compile cache, never writing to the repository` |
| End-to-end | same | `251 end-to-end: the replay CLI hides worker start-up behind pre-warmed workers (median workerLoadMs at most half of workerBootMs) with an unchanged report` |
| End-to-end | `test/eval-replay-load.test.js` | `251 end-to-end: case 29 passes under the documented load profile (opt-in: VET_EVAL_LOAD_LOOPS)` |

## #329 verification design

Keep PR #345's explicit one-spare and on-demand runs, fork-order checks and full report comparison. Emulate `os.availableParallelism()` at two CPUs for the full comparison and at one CPU for a short replay. In the warm scenario, a preload pauses both early workers before they load their eval modules. It identifies the spare when the CLI assigns the first case, releases both workers, then waits for real ready messages before forwarding that case. The second case must use the spare, report positive `workerBootMs`, and report `workerLoadMs` of zero. This proves the overlap at depth 1 with a scheduler-independent event order. The opt-in #251 load test continues to enforce the overall replay budget.

Put the controller and resource stubs in test helpers. Bound the IPC gate, reuse the #265 replay process-group runner and keep the inner replay deadline below the test deadline. A stalled gate identifies the spare and failed wait, and the tests verify worker, temp directory and cache cleanup. Production code, host default selection, clinical digest inputs and recordings are outside the change.
