# #297 plan

## Approach

Option (c2) from `clarify.md`: a per-run esbuild bundle of `lib/eval/worker.js`'s module graph. The pi SDK is tree-shaken
to what the replay path uses. Replay case workers are forked from the bundle.

## Changes

| File | Change |
| --- | --- |
| `lib/eval/workerBundle.js` (new) | `bundleWanted` (flag rule), `bundleState` (fresh / stale / corrupt / missing), `unsupportedInputs`, `withOwnLocation`, `buildWorkerBundle` (esbuild, in-memory output, refusal rules) and `createWorkerBundle` (one bundle per run, serialised checks, rebuild cap, fallback, release). |
| `lib/eval/runner.js` | `createEvalLauncher({ bundle })`: each spawn asks the bundler for `{ script, bundled }`. The bundle is built inside the run's compile cache directory when the run has one. `close()` and `abortSync()` release the bundle before the cache. `onSpawn` reports `script` and `bundled`. Synthetic plus bundle is refused. |
| `scripts/eval.js` | The replay CLI passes `bundle: bundleWanted({ replay })`. A bad `VET_EVAL_BUNDLE` is refused before any case runs. |
| `package.json` / `package-lock.json` | `esbuild` 0.28.2 as an exact devDependency (already installed through `tsx`). |
| `docs/devops/eval-suite.md` | A short #297 note: the bundle, the flag and the memory figure. |

`lib/eval/workerPool.js`, `lib/eval/worker.js` and every digest input are unchanged. `DEFAULT_PREWARM` and `prewarmDepth()`
belong to #298 and are untouched.

## Isolation

Unchanged. `spawnWorker` still forks one process per case in its own fresh temp directory, and a worker is still single-use.
Only the file the process starts from changes.

## Tests (AC3)

- **Unit** (`test/eval-worker-bundle.test.js`):
  - the flag rule;
  - `bundleState` against real files (touched, resized, deleted, tampered, unreadable);
  - the bundler's decisions with a stub build (build once, reuse, rebuild on stale or corrupt, cap, fallback, release);
  - location pinning and refusal patterns;
  - no esbuild means no bundle.
- **Integration** (same file):
  - #251's isolation scenario through bundled workers, equal to a source worker's result;
  - a corrupt bundle rebuilt before the next fork;
  - no esbuild means a source worker;
  - `abortSync` leaves no bundle;
  - with a compile cache, the bundle is inside it, so #292's SIGKILL leftovers are unchanged.
- **End-to-end** (`test/eval-worker-bundle-e2e.test.js`): two concurrent CLI replays, bundled and `VET_EVAL_BUNDLE=0`. The test checks:
  - the median `workerBootMs` is at most half;
  - the scored report hashes are identical;
  - `clinicalBehaviorDigest()` is unchanged;
  - nothing is left in TMPDIR.
- **AC2:** the existing opt-in `test/eval-replay-load.test.js` (case 29 under busy loops) now runs bundled workers through the CLI. The validator runs it under `docker --cpus=4`.
