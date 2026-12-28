# Round 25 independent validation (Claude)

**Branch:** `r25/integration`, from `r25/plan` (`38a166c`).
**Items:** #295, #298 and #297.
**Integrated head (validated):** `5c696bc`, plus this record. The first validation pass ended at `059b081`; the owner then chose to fix the blocking build, ship #297 and keep it open with AC2 unticked. That follow-up is in "V3 follow-up: the bundle build off the critical path" below.

Validation added these fixes on top of the merges:
- V1: `915e5ef`.
- V2: `f36936d` (red) and `cc522c3` (fix).
- V4 docs: `3cabb4c` (red) and `059b081` (docs).
- V3, background build: `06c52ec` (red) and `d6b76f9` (fix).
- V4 memory gate: `53975d5` (red) and `c962881` (fix).
- V3 and V4 docs: `d2cea52` (red) and `5c696bc` (docs).

**Verdicts:**
- **#295:** accept. AC1 and AC2 are met and tested at all three levels; the mutation turns 5 of 8 tests red. The two Low findings the developer recorded are confirmed (V9).
- **#298:** accept. AC1 to AC3 are met. The memory figures are now reconciled with #297 (V4, fixed here in the guide). `WORKER_RSS_MB` stays 200 because source workers still serve live, synthetic, `VET_EVAL_BUNDLE=0` and fallback runs.
- **#297:** **ship, and keep the issue open with AC2 unticked** (the owner's decision).
  - AC1 and AC3 are met: the boot is far more than halved, the digest is unchanged, the isolation is unchanged, and the report hash is identical.
  - **AC2 is not met.** Case 29 fails under `docker --cpus=4` at 64 loops in every variant.
  - **V3 is fixed.** The build no longer blocks a fork, and under the quota a bundled run completes at least as many cases as source on average.
  - The full suites went red twice on #297's new dependency (V1 and V2, both fixed here).
  - The first pass's verdict was "needs fixes", because the blocking build made a bundled run worse than source.

## Merge record

Each branch was merged with `git merge --no-ff`, in the plan's order.

| Order | Branch | Tip | Merge commit | Conflicts |
| ---: | --- | --- | --- | --- |
| 1 | `r25/295-retention-rename-cleanup` | `8643be5` | `776576e` | none |
| 2 | `r25/298-eval-prewarm-default` | `13c6975` | `90a06b4` | none |
| 3 | `r25/297-eval-worker-boot` | `c7d40af` | `2688e08` | **1:** `lib/eval/runner.js` |

**The conflict.** Both branches changed `createEvalLauncher`'s signature:
- #298 made the default depth `prewarmDepth({ env })`, with `env` first so the default can read it;
- #297 added the `bundle` option and the guard that bundling is for replay runs only.

I kept both: `{ env = process.env, depth = prewarmDepth({ env }), total, synthetic, compileCache, bundle = false, onSpawn }`, together with #297's comment and guard.

Git auto-merged `scripts/eval.js` and `docs/devops/eval-suite.md`:
- In `scripts/eval.js`, #298's `prewarm` timing field and #297's `bundleWanted` calls are in separate hunks.
- In `docs/devops/eval-suite.md`, #297's "Worker bundle (#297)" paragraph follows #298's memory paragraph.

I read the merged files. Both behaviours are present and nothing is duplicated.

## Commands and counts

**Environment:**
- macOS, 10 cores, Node v24.20.0, npm 12.1.0.
- Docker Desktop: a 10-CPU Linux VM with 8.3 GB and cgroup v2. Its containers run `node:24`, which is v24.24.0.
- Host load: other sessions' work ran alongside this one. The load average was 7 to 35; `uptime` before and after each run is in the notes.
- **PostgreSQL:** a throwaway `postgres:16` (16.15) on a random `127.0.0.1` port, with TLS enabled by CI's `ALTER SYSTEM` steps (`SHOW ssl` returned `on`).
  - The password came from `openssl rand -hex 16` and was kept in a mode-600 scratch file. It was never committed.
  - I grepped every committed log for it: no match.
  - The container and the file were removed at the end.
- **Load:** `specs/265-eval-replay-load/evidence/load-profile.mjs`.
- **Logs:** summary lines are in [logs/gates.log](logs/gates.log). The full `npm test` logs (about 0.6 MB each) were kept outside the repository.

| # | Command | SHA | Tests | Pass | Fail | Skip | Result |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `npm ci` | `2688e08` | | | | | Pass: 0 vulnerabilities. npm 12 blocked install scripts for esbuild, fsevents and protobufjs; esbuild works without its postinstall (`0.28.2` loads through `@esbuild/darwin-arm64`) |
| 2 | `npm test` (no `VET_PG_TEST_URL`) | `2688e08` | 2048 | 1989 | **1** | 58 | **Fail (166 s, load 18 to 32):** `67 unit AC1`, the dependency range guard. #297 added `esbuild` without updating it. This is **V1**, fixed in `915e5ef`, and `test/dependency-security.test.js` then passes 3 of 3 |
| 3 | `VET_PG_TEST_URL=… npm test` | `915e5ef` | 2152 | 2150 | **1** | 1 | **Fail (190 s, load 20 to 17):** `HA-06 AC1/AC2`. The node_modules reuse `cmp`s the whole lockfile, and #297's root-only lock change breaks it. This is **V2**, fixed in `cc522c3`; the HA-06 file and the new V2 tests then pass 3 of 3 (`logs/v2-green.log`) |
| 4 | `VET_PG_TEST_URL=… npm test`, 8 busy loops | `cc522c3` | 2154 | 2153 | 0 | 1 | **Pass (253 s, load 8 rising to 33).** #251's speed-up: `251 end-to-end … pre-warmed workers` passed in 23.0 s (round 24's loaded rerun took 37.8 s). #297's E1 reported a median `workerBootMs` of 357 ms bundled against 3,842 ms from source |
| 5 | `VET_PG_TEST_URL=… npm run test:storage-guard` | `cc522c3` | 2154 | 2151 | **2** | 1 | **Fail (334 s, load 28 to 19), then passed on rerun:** `HA-03 e2e (PostgreSQL)` (#242's file: "the surviving replica stays ready") and `HA-04 integration (PostgreSQL)` ("an expired turn lease is recovered by another replica", not filed: **V8**). "Storage write check passed (83140 records)". **Rerun once** of those two files: 7 of 7 pass (load 16) |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `cc522c3` | 36 | 36 | 0 | 0 | Pass: capture 100.00%, safety 100.00% (5 s, bundled workers) |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `cc522c3` | 24 | 24 | 0 | 0 | Pass: every Rx count at its total (1 s). My first attempt passed `--suite rx` as one zsh word and failed on "Unknown option"; that was my shell error, not the code's |
| 8 | `QA_CHROME=… npm run test:browser` | `cc522c3` | 66 | 66 | 0 | 0 | Pass (37 s) |
| 9 | `npm run test:docker` | `cc522c3` | 33 | 33 | 0 | 0 | Pass (308 s, load 35) |
| 10 | `VET_PG_TEST_URL=… npm run test:archive` | `cc522c3` | 19 | 19 | 0 | 0 | Pass (27 s) |
| 11 | `node scripts/audit-gate.js` | `cc522c3`, `059b081` | | | | | Pass (exit 0) |
| 12 | `git diff --check r25/plan...HEAD` | `cc522c3`, `059b081` | | | | | Clean |
| 13 | `actionlint` | `cc522c3`, `059b081` | | | | | Clean |
| 14 | AC2: `docker run --rm --cpus=4 … VET_EVAL_LOAD_LOOPS=64 node --test test/eval-replay-load.test.js` (bundled, the default) | `cc522c3` | 1 | 0 | **1** | 0 | **Fail.** Case 29's first replay hit its 170 s deadline at `cases-loaded`, with 0 of 36 cases done (`logs/ac2-docker-cpus4-bundled.log`). See V3 |
| 15 | The same command with `VET_EVAL_BUNDLE=0` (source control) | `cc522c3` | 1 | 0 | **1** | 0 | **Fail:** deadline at case 12 of 36 (`logs/ac2-docker-cpus4-source.log`) |
| 16 | `npm test` (no PostgreSQL), final head | `059b081` | 2051 | 1993 | 0 | 58 | Pass (173 s, load 8 to 12) |

**How AC2 was run.**
- The developer's command copies the worktree. A worktree's `.git` file points outside the mount, so each container instead got `git archive HEAD` (`cc522c3`) and ran `npm ci` itself.
- **Docker applies a real CFS quota here:**
  - `/sys/fs/cgroup/cpu.max` is `400000 100000`;
  - in the container, `os.availableParallelism()` is 4 and `os.cpus().length` is 10;
  - #298's rule therefore picked depth 2, the memory cap on the 8.3 GB VM.
- **AC2 is not proven; it is disproven** on this host.

## Digests

Computed with `clinicalBehaviorDigest()` (`lib/eval/clinicalReport.js`) and `rxBehaviorDigest()` (`lib/rx/behavior.js`), on the integrated head and on a detached `main` worktree.

| | `main` `08ca72e` | `r25/integration` `cc522c3` (and `059b081`, which changes no digest input) |
| --- | --- | --- |
| clinical | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` |
| rx | `7ad7b2465421fdf43654c8189c135c4c1055829adaf3a68dc5efcca068e54bc0` | `7ad7b2465421fdf43654c8189c135c4c1055829adaf3a68dc5efcca068e54bc0` |

**No change.** No paid live report is needed.

## Mutation results

Each mutation was a local edit, never committed, and was reverted with `git checkout`.

| Item | Mutation | Tests run | Result |
| --- | --- | --- | --- |
| #295 | `fs.rm(staging, …)` only, after the rename too | the 3 #295 files | **5 of 8 red:** the unit (proven defect, retry, clean-up failure), integration and e2e tests. The 3 pre-rename guards stay green, as they should (`logs/mutation-295.log`) |
| #298 | `prewarmDepth()` returns 4 when unset | the 3 #298 files and `eval-worker-pool.test.js` | **2 of 17 red:** the e2e (a stubbed 4-vCPU host picks 3) and the unit override test. The integration test stays green on this 10-CPU host, where the rule also gives 4 (`logs/mutation-298.log`) |
| #297 | Bundle off by default (`raw === '1'`) | `eval-worker-bundle*.test.js` | **1 of 8 red:** U1. E1 sets `VET_EVAL_BUNDLE` explicitly, so only U1 pins the CLI default (nit V7) |
| #297 | Stale bundle: input size and mtime checks removed | `eval-worker-bundle.test.js` | **1 of 7 red:** U2 (`logs/mutation-297-stale.log`). A real first-party edit is detected and rebuilt (`logs/probes-297.log`) |
| #297 | Bundle and source diverge: only the bundled scorer scores `*.weightKg` false (an `onLoad` rewrite in `workerBundle.js`) | the bundled CLI replay (what CI's `eval` job runs), the source replay, then `eval-worker-bundle-e2e.test.js` and `eval-replay.test.js` | **The `eval` job alone does not catch it:** the bundled replay PASSES at capture 99.87%, over the 0.95 threshold, while source gives 100%. **`npm test` catches it:** E1 (the scored-report hash, and "capture 100.00%") and `29 end-to-end` go red, 2 of 6. CI runs both in the `test` job (`logs/mutation-297-divergence.log`). A first attempt, removing case folding, changed nothing observable: no fixture depends on it |

**Judgement on the CI gate (#297).**
- **What runs bundled code now:**
  - CI's `eval` job (`npm run test:eval -- --replay`);
  - `npm test`'s replay tests (case 29, #251's and #265's e2e tests) and `npm run test:eval -- --replay` itself.
- **What still runs source:**
  - the `--suite rx` replay, which is in process;
  - the #251 unit and integration tests that fork through `createEvalLauncher` without `bundle`;
  - E1's source run.
- **The divergence check already exists.** E1 runs a bundled and a source replay side by side in every CI `test` job. It compares the whole scored report and its traces (everything except the date and tool durations), so a divergence between the bundle and the source turns CI red, as the mutation shows.
- **So I made no CI change.** Pinning the `eval` job to source would drop the bundle from the gate without adding coverage.
- **Nit V7:** E1 asserts the timing ratio before the hash. A future timing flake would hide a hash result in the same run; asserting the hash first would be clearer.

## Edge-case review

**#297** (`logs/probes-297.log`):
- **A source change between two runs:** every run builds a fresh bundle in its own directory. A first-party edit during a run is detected and rebuilt (U3, and the probe). A `package.json` change is not detected: esbuild doesn't list it as an input (V5).
- **Concurrent builds by two replays:** each replay has a separate `bundle-*` inside its own compile cache directory. Two concurrent replays pass, as in E1 and the measure-memory runs.
- **A read-only temp directory:** bundled and source fail in the same way (capture 0%), because a case can't create its own directory either. This is not a regression.
- **Ctrl-C during the build:** SIGINT at 150, 400, 800 and 1,500 ms leaves nothing in TMPDIR, and the exit code is 130, or the default SIGINT before the handler is installed.
- **The storage guard while bundling:** it passes. The count of `vetscribe-eval-*` directories in the system temp directory was 30 before and 30 after (all from 27 and 28 December).
- **`defineTool`:** `dist/core/extensions/types.js` has no imports, and `defineTool` is `return tool`. Tree-shaking it is safe. But the bundle also drops the side effects of importing the SDK index, which a source worker has (V6):
  - SIGINT and SIGTERM listeners;
  - undici's global `EnvHttpProxyAgent` dispatcher.
- **New dev dependency:**
  - esbuild 0.28.2 is MIT, the same version tsx already locked, and an exact pin;
  - the audit gate passes;
  - the production image runs `npm ci --omit=dev`, so it never has esbuild, and only replays use it.
  - The #67 guard and the HA-06 lock reuse broke on it (V1, V2).

**#298:**
- **1 CPU:** depth 1 (`max(1, 0)`), so one spare competes with the running case (nit V10).
- **A low-memory host:** 4 GiB gives 0, and 2 GiB gives 0 (`max(0, -1)`).
- **An explicit `VET_EVAL_PREWARM`:** 0 to 8 always wins without reading the host, and invalid values are refused (unit and e2e).
- **A cgroup CPU quota:** in Node 24.24 in `docker --cpus=4`, `availableParallelism()` returns 4, so the quota is followed. The guide's advice to set the depth explicitly in a container is conservative, not wrong.
- **The #251 test's stubbed 10-CPU, 16 GiB host is justified.** That assertion checks the cap of 4 on a large host. The rule itself is pinned by #298's own tests, and the real-host case is in #298's integration test.

**#295:**
- **A failure inside the clean-up:** the original EIO propagates, and `retentionCleanup` is `{ phase: "renamed", code: "EACCES" }`, with no path (unit).
- **EIO at each sync:**
  - the staging directory sync (unit and integration) and a failing rename (unit) remove the staging directory;
  - the backup directory sync (unit, integration and e2e) removes the renamed directory;
  - a per-file fsync fails before the rename, so it takes #250's existing staging path.
- The two Low findings are confirmed by reading the code (V9).

## Memory (#298 and #297 reconciled)

`node specs/298-eval-prewarm-default/evidence/measure-memory.mjs <depth> <replays>` on `cc522c3` (`logs/memory.log`):

| Run | Worker median | Largest child | CLI max | Peak per replay | Peak total |
| --- | ---: | ---: | ---: | ---: | ---: |
| bundled, depth 0, 1 replay | 76 MB | 495 MB (esbuild) | 310 MB | 757 MB | 757 MB |
| bundled, depth 2, 1 replay | 80 MB | 515 MB | 309 MB | 755 MB | 755 MB |
| bundled, depth 4, 1 replay | 80 MB | 506 MB | 294 MB | 752 MB | 752 MB |
| bundled, depth 8, 1 replay | 76 MB | 476 MB | 293 MB | 1049 MB | 1049 MB |
| bundled, depth 4, 2 replays | 80 MB | 580 MB | 263 MB | 762, 693 MB | 1455 MB |
| bundled, depth 8, 2 replays | 79 MB | 559 MB | 285 MB | 1029, 1048 MB | 2049 MB |
| source, depth 4, 1 replay | 191 MB | 212 MB | 194 MB | 1103 MB | 1103 MB |
| source, depth 4, 2 replays | 180 MB | 198 MB | 181 MB | 919, 921 MB | 1840 MB |
| bundled, depth 4, 1 replay, 4 busy loops | 81 MB | 501 MB | 300 MB | 762 MB | 762 MB |

The "37 workers" of a bundled run are 36 case workers plus esbuild's service process. Its RSS is the largest child.
- **The guide now states both figures.** In `docs/devops/eval-suite.md`'s "Worker bundle (#297)" paragraph:
  - about 80 MB per bundled worker;
  - the esbuild build, at about 0.6 GB, and the CLI, at about 300 MB;
  - about 0.75 GB per bundled replay at depths 0 to 4 and 1.05 GB at depth 8;
  - about 1.5 GB for case 29 at depth 4 and 2.0 GB at depth 8.
- **Why the 200 MB budget stays:** live, synthetic, `VET_EVAL_BUNDLE=0` and fallback runs still use source workers.
- **Small hosts:** the guide advises `VET_EVAL_BUNDLE=0` on a 4 GiB host.
- **The test:** `test/eval-memory-docs-r25-v4.test.js` pins this (red in `3cabb4c`, green in `059b081`).

## Findings

| ID | Severity | Bug | Evidence | Fixed here or to file |
| --- | --- | --- | --- | --- |
| V1 | **Important** | #297 | Full `npm test` red: `67 unit AC1` pins `devDependencies` exactly, and #297 added `esbuild` without updating it. CI's `test` job would fail | **Fixed here** (`915e5ef`): the guard lists `esbuild: "0.28.2"`, with its reason. That test is the red evidence |
| V2 | **Important** | #297 (exposes a fragile gate) | PostgreSQL `npm test` red: `HA-06 AC1/AC2`. `compat-previous-release.sh` with `VET_COMPAT_REUSE_NODE_MODULES=1` `cmp`'d the legacy ref's lockfile against the candidate's. #297 changed only the root manifest entry, and the installed tree is identical. CI's storage-guard step would fail | **Fixed here** (`f36936d` red, `cc522c3` fix): `scripts/lock-tree-match.js` compares every installed package entry, and reuse is still refused on any installed difference. A unit and an integration test, plus HA-06 as the e2e |
| V3 | **Important** | #297 AC2 | Case 29 at 64 loops under `docker --cpus=4` fails in every variant (deadline 170 s): source at case 12 of 36; bundled (the default) at **0 of 36**; a prebuilt-bundle experiment at 30 of 36. The per-run esbuild build takes 2.4 s quiet but **83.6 s** under the quota with 64 loops (`logs/ac2-docker-build-probe.log`). Every fork waits for it, and case 29 builds twice. Quiet, the build also delays a replay's first case: 3.7 s bundled against 1.8 s from source (`logs/ac2-docker-probe.log`) | **Blocking build fixed here** (`06c52ec`, `d6b76f9`; see the V3 follow-up). **AC2 itself is to file**, or stays open on #297. Even a prebuilt bundle misses at 30 of 36 |
| V4 | Low | #298 and #297 | The guide gave 185 MB per worker, and #297's paragraph gave "84 MB at ready", but a bundled replay peaks at about 0.75 GB at any depth from 0 to 4: an esbuild process of about 0.5 to 0.6 GB, and a CLI of about 300 MB. On a 4 GiB host, two bundled replays (about 1.5 GB) exceed the quarter of memory that #298's rule promises | **Fixed here.** Docs: `3cabb4c` and `059b081`, updated in `d2cea52` and `5c696bc`. Behaviour: `53975d5` and `c962881`; the build now starts only when the CLI, the build and depth + 1 workers fit each replay's share |
| V5 | Nit | #297 | Staleness tracks esbuild's metafile inputs by size and mtime. A `package.json` edit (`exports`, `main`), or a same-size edit that keeps the mtime, is not detected within a run (`logs/probes-297.log`) | To file, with V3 (a content hash of the inputs and the package manifests it resolved) |
| V6 | Nit | #297 | Bundled workers skip the SDK index's import-time side effects: SIGINT and SIGTERM listeners, and undici's global dispatcher. Replays are network-free and E1's hashes match, so there is no scored effect today | Note. E1 guards it; record it in #297's docs if V3's fix touches the bundle |
| V7 | Nit | #297 | Only U1 pins the CLI's bundled default, and E1 asserted timing before the hash | **Half fixed:** E1 now asserts the hash first (`06c52ec`). The default coverage is to file, with V5 |
| V8 | Low | pre-existing | `HA-04 integration (PostgreSQL)` lease recovery failed once in the storage-guard run under load (`actual: null`). It passed on rerun. #301 is the HA-04 e2e, not this test | To file |
| V9 | Low | #295 (developer's findings, confirmed) | (a) The backup directory isn't synced after the clean-up removes the renamed directory. (b) `migrate:legacy-json` doesn't print `retentionCleanup` | To file |
| V10 | Nit | #298 (developer's finding, extended) | On a 2-CPU host, #251's e2e runs at depth 1 and may not hide half the start-up. A 1-CPU host also gets depth 1 | To file, or leave as recorded |
| V11 | Note | environment | npm 12.1.0 blocks esbuild's postinstall (`allowScripts`). esbuild still works through its platform package | None |

### Proposed issues

1. **V3 (now AC2 only), tracked on #297, which stays open:** case 29 at 64 loops under `docker --cpus=4`.
   - Measured on `5c696bc`: source finishes 21 of 36 cases and bundled-on finishes 23. Either per-case CPU work falls further, or the owner re-scopes the profile.
   - A content-addressed bundle cache across runs would let the bundle help under contention. The prebuilt experiment reached 30 of 36.
2. **V4:** fixed here. Nothing to file.
3. **V5 and V7: "Worker bundle freshness and default coverage" (P3)**
   - AC1: freshness also covers each resolved `package.json`, and detects a change of content, not only of size and mtime.
   - AC2: an e2e test runs the CLI with `VET_EVAL_BUNDLE` unset and checks that bundled workers were used.
4. **V8: "Flaky test: HA-04 integration lease recovery returns null under load" (P3)**
   - AC1: find the timing window and replace it with an observable state change.
   - AC2: 20 consecutive full-file runs under 8 busy loops pass, with the command and the load recorded.
5. **V9: "Legacy retention: re-sync the backup directory after a clean-up, and print a failed clean-up" (P3)**
   - AC1: after the renamed directory is removed, the backup directory is synced on a best-effort basis.
   - AC2: when `retentionCleanup` is set, `migrate:legacy-json` prints a fixed extra line, with no path, in both text and `--json` output.
   - AC3: unit, integration and e2e tests.

## V3 follow-up: the bundle build off the critical path

The owner chose to fix the blocking build, ship #297, and keep #297 open with AC2 unticked. All of this is on `r25/integration` and test-first.

**The change** (`lib/eval/workerBundle.js`, `lib/eval/workerBundleBuild.js`, `lib/eval/runner.js`, `lib/eval/timings.js`, `scripts/eval.js`):
- **How the build runs.**
  - `createEvalLauncher` starts the build when the run starts.
  - The build runs in its own child process, which lowers its own priority to niceness 10. esbuild inherits that priority.
  - The child exits if the CLI goes away.
- **Forks never wait.**
  - `script()` never waits for the build.
  - Until a verified bundle is ready, every fork starts from source, spares included.
  - A spare already loading from source is used as it is. Later forks use the bundle.
  - A corrupt or stale bundle is rebuilt in the background, while that fork starts from source.
- **When the run stays on source.** A build that fails or produces nothing, or that takes longer than `BUILD_TIMEOUT_MS` (120 s, after which it is killed), ends the run on source.
- **Timings.**
  - The settled build is recorded as `{"stage":"bundle","outcome":…}`. The outcome is one of `ready`, `failed`, `timeout`, `memory` or `stale`, and never a path.
  - Each case line carries `bundled` 0 or 1.
- **V4 memory gate.** The build starts only when the CLI (200 MB), the build (`BUILD_RSS_MB`, 600 MB) and depth + 1 workers (200 MB each) fit each concurrent replay's share of a quarter of memory.
  - A 4-vCPU, 16 GB runner at depth 3 builds, and so does this 16 GiB host at depth 4.
  - Docker's 7.9 GiB VM at depth 2 doesn't: its outcome is `memory`.
- **Why the gate counts the workers.** With the build beside its source spares, a bundled replay peaks near 1.5 GB at depth 4, against 1.0 GB from source, and case 29 near 2.3 GB (`logs/memory-v3.log`, process-tree RSS).
- **The guide's "Worker bundle (#297)" paragraph states all of this.** The V4 doc test pins it.

**Tests (red, then green):**
- **Unit:**
  - `round 25 V3 unit: script() never waits for the build; a timed-out or memory-refused build leaves the run on source`: a held build, a 50 ms timeout, the memory gate with depth, and the closed outcomes;
  - `round 25 V3 unit: the bundle timing line carries only a closed outcome and numbers…`;
  - U3, rewritten: a rebuild happens in the background.
- **Integration** (`test/eval-worker-bundle-background-r25-v3.test.js`):
  - forks never wait for a held build;
  - a source spare forked before the bundle is ready is used as it is, and later forks are bundled;
  - **every golden case scores identically from source, from a ready bundle and in a mixed run** (all 36 cases, alternating source and bundled forks).
  - I1 to I3 now wait for `launcher.bundle.ready()` where they need bundled workers. I2 checks the run's bundle directory, `launcher.bundle.directory`.
- **End-to-end (E1):**
  - the bundled CLI run must be mixed, with at least one source case and one bundled case;
  - its `bundle` line is `["ready"]`, and the source run has none;
  - its scored-report hash equals the source run's, asserted before the timing ratio (V7);
  - the median is over its bundled cases.
  - On the final head: 31 of 36 cases bundled, a median of 156 and 270 ms against 3,710 and 3,340 ms from source.
- **`265 integration`:** the `bundle` line has no fixed position (it settles whenever the build does, or not at all when a 2-case run ends first). The stage order is therefore checked without it, and the line itself must carry a closed outcome.
- **Red:** `logs/v3-red.log`. The tests run against `c7fce63`'s code: the unit file can't load (no `BUILD_RSS_MB`), and all 4 V3 integration and E1 tests fail. The held-build test hits its 60 s timeout, because the old forks wait forever. Also `logs/v4b-red.log` and `logs/v3-doc-red.log`.
- **Green:** `logs/v4b-green.log` (12 of 12) and the final suites below.

**Mutation:** `script()` made `async` and awaiting the running build again turns 3 tests red (`logs/mutation-v3-forks-wait.log`):
- the V3 unit test (`script()` never waits);
- the held-build integration test, which times out at 60 s;
- the source-spare integration test.

**`docker --cpus=4` (`cpu.max 400000 100000`), mounting a `git archive HEAD` tarball, node:24 (v24.24.0).** These are the cases completed within the 170 s budget.

| Head | Run | `VET_EVAL_BUNDLE=0` (source) | Bundle on | Bundle outcome |
| --- | --- | --- | --- | --- |
| `c7fce63` (blocking build) | case 29, 64 loops | 12 of 36 | **0 of 36** | n/a |
| `d6b76f9` (background build, no memory gate) | quiet, one replay | 36 of 36 in 6.3 s | 36 of 36 in 6.8 s, 31 bundled | `ready` after 3.7 s |
| `d6b76f9` | 64 loops, one replay, two pairs | 9 and 13 | 15 and 11 | `timeout` at 120 s, so all from source |
| `d6b76f9` | case 29 (two replays), 64 loops, two pairs alternating | 3 and 19 | 14 and 14 | (runs on source until timeout) |
| `5c696bc` (final) | quiet, one replay | 36 of 36 in 7.5 s | 36 of 36 in 5.9 s, 0 bundled | `memory` (7.9 GiB VM, depth 2) |
| `5c696bc` | case 29, 64 loops | **21 of 36** | **23 of 36** | `memory` |

- **Never slower than source: met.** At the final head both runs start from source on this VM; the gate costs nothing and the counts are 23 against 21. With the build allowed (`d6b76f9`), the bundled runs averaged 13 against 11 for one replay, and 14 against 11 for case 29.
- **The noise is large:** source pairs ranged from 3 to 19 within one container.
- **The bundle helps only when the machine has room for it.** At 64 loops under the quota, the niced build never finishes within 120 s, so those runs end on source.
- **AC2 is still not met** in any variant (the logs are `logs/v3-docker-single-replay.log`, `logs/v3-docker-case29.log` and `logs/v3-docker-final.log`).

**#251's isolation and #292's leftovers.**
- Every case still gets its own single-use process and directory (I1, and the mixed-run integration test).
- The build child writes only inside the run's bundle directory: the compile cache directory, or `vetscribe-eval-bundle-*` when `NODE_COMPILE_CACHE` is set.
- The child exits when the CLI disconnects, so a SIGKILLed CLI leaves the same documented set as before, and the #292 SIGKILL e2e passes unchanged.
- **One nit:** a test process killed or timed out mid-build (no `close()`) can leave an empty `vetscribe-eval-bundle-*` directory. My red and mutation runs left five empty ones, which I removed. The final suites left none: the count was 30 before and after.

**Final suites (`5c696bc`):**

| Command | Tests | Pass | Fail | Skip | Notes |
| --- | ---: | ---: | ---: | ---: | --- |
| `VET_PG_TEST_URL=… npm run test:storage-guard`, a fresh PostgreSQL 16 container, TLS on, a random port and an `openssl rand` password (container and password removed afterwards) | 2160 | 2159 | 0 | 1 | "Storage write check passed (110697 records)". 216 s, load 6 to 12 |
| `npm test`, no PostgreSQL | 2056 | 1998 | 0 | 58 | 194 s |
| `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | 36 | 36 | 0 | 0 | |
| `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | 24 | 24 | 0 | 0 | |

- The audit gate, `git diff --check r25/plan...HEAD` and `actionlint` are clean.
- **Digests are unchanged:** clinical `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd`, rx `7ad7b2465421fdf43654c8189c135c4c1055829adaf3a68dc5efcca068e54bc0`.

## PR #330 CI follow-up: E1 recorded no bundle outcome

**The failure.** CI run 52372546411, `test` job, storage-guard step: 2,158 of 2,160 tests passed. E1 (`test/eval-worker-bundle-e2e.test.js:58`) expected the bundled run's `bundle` outcomes to be `['ready']`, but they were `[]`.

**The cause: the run ended before its background build, not the memory gate.**
- The memory gate stops at launcher start and recorded `memory` straight away; the Docker runs show `{"outcome":"memory"}`. The `failed` and `timeout` paths also reported.
- The only path with no report: `release()` aborted a still-running build and returned without reporting.
- On the 4-vCPU runner, at full-suite concurrency, the niceness-10 build had not finished when the 36-case replay ended, after about 52 s.
- **Reproduced** (`logs/e1-ci-repro.log`): on `f2d413c`, a CLI replay whose build child is frozen with SIGSTOP right after it forks ends with **0** bundle lines, both for 3 cases and for 36. Locally the build otherwise wins, at about 1.5 s quiet, and still finished in a 1-case run under 24 busy loops.

**The fix** (`3c742fb` and `f74db72` red, `f75c5a4` fix):
- **Exactly one outcome per bundled run.**
  - The outcome is reported once, when the run ends: by `release()` at the end of the run, or by `releaseSync()` for an interrupted run.
  - The new outcome `cancelled` means the build was still running then.
  - A rebuild doesn't add a second line.
  - In the CLI, the `bundle` line now comes just before `scored`. The 265 integration test checks the exact stage order again.
- **E1 is deterministic.**
  - It runs the bundled CLI replay with the test seam `VET_EVAL_BUNDLE=wait`: the run waits for its bundle, built at normal priority, before its first fork.
  - It asserts:
    - `bundle` outcomes `['ready']`;
    - every measured case bundled;
    - the source run all-source, with no outcome;
    - the scored-report hash identical to source, asserted before the timing ratio;
    - a bundled median `workerBootMs` of at most half the source median;
    - an unchanged digest.
  - The mixed-run proof stays in `test/eval-worker-bundle-background-r25-v3.test.js`, under control.
- **A new end-to-end test, "a replay that ends before its bundle build records exactly one outcome, cancelled",** freezes the build child and checks:
  - exactly `['cancelled']`;
  - every case ran from source;
  - the frozen build was killed;
  - nothing was left in TMPDIR.
- **Docs:** the guide lists `cancelled` and the `wait` seam, and the V4 doc test pins both.

**Red:** `logs/e1-ci-red.log`. Against `f2d413c`'s code, 4 tests fail:
- the unit file can't load: no `bundleWaits`;
- E1 itself, which rejects `wait`;
- the `cancelled` e2e, with actual `[]`;
- the 265 integration test.

**Counts** (`f75c5a4`):
- E1 ×20 under 8 busy loops (`logs/e1-x20-load8.log`, load 11 to 29): **20 pass, 0 fail**. The bundled median `workerBootMs` was 61 to 70 ms, against 671 to 798 ms from source.
- Then `eval-worker-bundle.test.js`, `eval-worker-bundle-background-r25-v3.test.js` and `eval-worker-bundle-e2e.test.js` under the same load: **15 of 15 pass**.
- `npm test` without PostgreSQL: 2,058 tests, 2,000 pass, 0 fail, 58 skipped.
- The audit gate passes.
- The digests are unchanged: clinical `92649a0f…` and rx `7ad7b246…`.
- No build child or new `vetscribe-eval-*` directory was left; the count stayed 30.
