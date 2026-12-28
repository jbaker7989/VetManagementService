# #297 converge

**Branch:** `r25/297-eval-worker-boot` on `r25/plan` (38a166c). **Option:** (c2), a per-run esbuild bundle of the worker
graph with the pi SDK tree-shaken (`clarify.md` Q2 and Q3).

## Acceptance criteria

| AC | Status | Evidence |
| --- | --- | --- |
| AC1: median `workerBootMs` falls by at least half; digest and isolation unchanged | **Met** | Interleaved forks: 367 ms to 53 ms (0.14x, `characterize.log`). CLI replays: 432 ms to 41 ms run one after the other (`report-hash.log`), and 776 ms to 89 ms concurrently (`green.log`). Digest `92649a0f…` is unchanged against `r25/plan` (`digest.log`). Still one fresh single-use process and directory per case (I1). |
| AC2: case 29 passes at 16 loops per core under `docker --cpus=4` | **Not verified here** | Not run on this shared host (the brief excludes the Docker suites). Command below for the validator. |
| AC3: unit, integration and e2e coverage | **Met** | U1 to U4, I1 to I3 and E1 (table below); red in `red.log`, green in `green.log`. |

Derived requirements:
- **R1:** `repro.log` and `clarify.md`.
- **R2:** no digest input changed (`digest.log`); no worker reuse.
- **R3:** the bundle lives in the run's compile cache directory, or in `vetscribe-eval-bundle-*` in the system temp directory. It is removed by `close()` and `abortSync()`, and #292's SIGKILL leftovers are unchanged (I3, and the existing #292 e2e test).
- **R4:** a corrupt or stale bundle is rebuilt; no esbuild, or a refused build, means source (U2, U3, I2).
- **R5:** the report hash is identical across bundled, source and `r25/plan` (`report-hash.log`, E1).
- **R6:** esbuild 0.28.2 is an exact devDependency, already installed through tsx; the audit gate passes.
- **R7:** RSS at ready is 84 MB bundled against 181 MB from source (`characterize.log`).

## Tests

| ID | Test | Level | ACs |
| --- | --- | --- | --- |
| U1 | `297 unit: the bundle is used for replay runs only, by default, and VET_EVAL_BUNDLE accepts only 0 or 1` | unit | AC1 (scope), AC3 |
| U2 | `297 unit: only an intact bundle whose every input is unchanged is fresh; anything else is corrupt or stale` | unit | AC1, AC3, R4 |
| U3 | `297 unit: a run builds once, reuses a fresh bundle, rebuilds a stale or corrupt one, and otherwise starts from the sources` | unit | AC1, AC3, R3, R4 |
| U4 | `297 unit: modules keep their own location, and a module-relative lookup the bundle cannot keep refuses it` | unit | AC1, AC3, R4 |
| I1 | `297 integration: bundled pre-warmed cases each get a fresh worker and directory, and no state crosses cases` | integration | AC1 (isolation), AC3, R5 |
| I2 | `297 integration: a corrupt bundle is rebuilt before the next fork, a run without esbuild starts from source, and an interrupted run leaves no bundle` | integration | AC3, R3, R4 |
| I3 | `297 integration: a run with a compile cache builds its bundle inside it, so a SIGKILLed CLI leaves nothing new behind` | integration | AC3, R3 |
| E1 | `297 end-to-end: bundled replay workers boot in at most half the time of source workers, with an identical scored report and behaviour digest` | e2e | AC1, AC3, R5 |
| (existing) | `251 end-to-end: case 29 passes under the documented load profile (opt-in: VET_EVAL_LOAD_LOOPS)`; the CLI now forks bundled workers | e2e | AC2 |

- U1 to U4 and I1 to I3 are in `test/eval-worker-bundle.test.js`; E1 is in `test/eval-worker-bundle-e2e.test.js`.
- **Red** (`red.log`, commit `test: red tests for #297`): E1 fails on the bug itself, 803 ms against 818 ms, because the flag had no effect. The unit and integration file fails because `lib/eval/workerBundle.js` doesn't exist yet.
- **I3 was added after red.** The existing #292 SIGKILL test caught a separate bundle directory as a new leftover.
- **Mutation** (`gates.log`): with the speed-up switched off, E1, I1, I2 and I3 go red. The first mutation run showed that I2 could corrupt the source worker when no bundle existed; it was caught and restored before the commit. I2 now asserts that it is corrupting a temp bundle (see `gates.log`).

## For the validator

AC2 needs a Linux `node_modules`, because esbuild's binary is per platform. From the repository root:

```sh
docker run --rm --cpus=4 -v "$PWD":/src:ro node:24 bash -c '
  cp -a /src /app && cd /app && rm -rf node_modules && npm ci --no-audit --no-fund &&
  VET_EVAL_LOAD_LOOPS=64 node --test test/eval-replay-load.test.js'
```

64 loops is 16 per core on 4 CPUs. Round 22 V2 failed this at case 24 of 36. For a source-worker control, prefix
`VET_EVAL_BUNDLE=0`. The load test and case 29 (`test/eval-replay.test.js`, `{ ...process.env, ... }`) pass it through.
Case 29 sets its own `NODE_COMPILE_CACHE`, so its runs build the bundle in `vetscribe-eval-bundle-*` in its TMPDIR,
and the test checks that this is removed.

Edge cases from the plan:
- a stale or corrupt artifact: U2, U3 and I2;
- the source changing between runs: each run builds afresh;
- the source changing during a run: stale, so rebuilt, up to 3 builds, then source;
- an artifact left after Ctrl-C: I2 and the existing V1 tests;
- the storage guard: the bundle is only ever in the system temp directory, and the guard allows TEMP.

## Findings not fixed

| Severity | Finding |
| --- | --- |
| P3 (input to #298) | Per-worker memory has fallen from about 181 MB to about 84 MB for replay workers. #298's documented 185 MB per worker, and the peaks derived from it, apply only to source workers: live, synthetic and `VET_EVAL_BUNDLE=0`. The validator should reconcile the numbers in `docs/devops/eval-suite.md`. |
| P3 | The bundle relies on `@earendil-works/pi-coding-agent` having no needed import-time side effects for `defineTool`. A future SDK release that does need one would show up as a changed report hash in E1. A lighter `lib/tools.js` import (`defineTool` from the SDK's types module, or a local identity) would make the bundle unnecessary for the tree-shaking part. That is a digest change and needs a new live clinical report. |
| P3 | Live and synthetic runs still pay the full source start-up (about 370 ms per worker here). Bundling them would need the full SDK, including native and WASM modules and the extension loader, which the bundle refuses. |
| info | About 30 `vetscribe-eval-*` directories from 27 and 28 December are in this host's shared system temp directory. They come from earlier killed runs, not this branch. |
