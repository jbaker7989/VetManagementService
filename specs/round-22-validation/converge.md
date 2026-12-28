# Round 22 independent validation (Claude)

**Branch:** `r22/integration`, from `r22/plan` (`8aeeea2`).
**Items:** #267, #249 and #251.
**Integrated head before validation fixes:** `6a1981b`.
**Head after validation fixes:** `ca69577` (red `1880629`, green `ca69577`), plus this record.

**Verdicts:**
- **#267:** accept.
- **#249:** accept. The nits are listed below.
- **#251:** accept, now that V1 is fixed on this branch. V1 was a clean-up regression on interrupted runs, against AC2. AC4 is met only as reworded; see "How to read #251's AC4".

## Merge record

Each branch was merged with `git merge --no-ff`, in the plan's order. There were no conflicts.

| Order | Branch | Tip | Merge commit | Conflicts |
| ---: | --- | --- | --- | --- |
| 1 | `r22/267-nonpositive-pid-lock` | `e05e911` | `44fbae5` | none |
| 2 | `r22/249-audit-tracker-eviction` | `4efb42e` | `6064ffc` | none. #249 touches `server.js` and `lib/metrics.js`, and no other round 22 branch does |
| 3 | `r22/251-golden-replay-load` | `58e0b38` | `6a1981b` | none |

Validation commits on top:
- `1880629`: `test: red tests for an interrupted eval run's clean-up (round 22 validation V1, #251 AC2)`.
- `ca69577`: the V1 fix.

## Commands and counts

**Environment:**
- macOS with 10 cores and Node v24.20.0.
- Other sessions were running on the host. The load average was 9 to 30 before the deliberate load runs, and 22 to 97 at the start of run 2.
- **PostgreSQL:** a throwaway `postgres:16` (16.15) on a random `127.0.0.1` port.
  - The password came from `openssl rand -hex 16`. It was kept in a mode-600 scratch file outside the repository, never committed, and deleted at the end.
  - TLS was enabled with CI's `ALTER SYSTEM` steps.
  - The container was removed afterwards.
- **Load:** busy loops from `specs/265-eval-replay-load/evidence/load-profile.mjs`.
- **Output:** summary lines are in [evidence/gates.log](evidence/gates.log).

| # | Command | SHA | Tests | Pass | Fail | Skip | Result |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `npm ci` | `6a1981b` | | | | | Pass: 0 vulnerabilities (4 s) |
| 2 | `npm test` (no `VET_PG_TEST_URL`) | `6a1981b` | 1934 | 1880 | 0 | 54 | Pass (145 s) |
| 3 | `VET_PG_TEST_URL=… npm test`, quiet | `6a1981b` | 2038 | 2037 | 0 | 1 | Pass (182 s). Case 29 took 37.3 s |
| 4 | `VET_PG_TEST_URL=… npm test`, 8 busy loops (load average 22 rising to 33) | `6a1981b` | 2038 | 2037 | 0 | 1 | Pass (219 s). Case 29 took 42.9 s |
| 5 | `VET_PG_TEST_URL=… npm run test:storage-guard` | `6a1981b` | 2038 | 2037 | 0 | 1 | Pass (189 s). Storage write check passed (83216 records) |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `6a1981b` | 36 cases | 36 | 0 | | PASS: capture 100.00%, safety 100.00% (12 s) |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `6a1981b` | 24 cases | 24 | 0 | | PASS: every Rx count passed (2 s) |
| 8 | `QA_CHROME=… npm run test:browser` | `6a1981b` | 64 | 64 | 0 | 0 | Pass (27 s) |
| 9 | `npm run test:docker` | `6a1981b` | 30 | 30 | 0 | 0 | Pass (207 s) |
| 10 | `VET_PG_TEST_URL=… npm run test:archive` | `6a1981b` | 19 | 19 | 0 | 0 | Pass (29 s) |
| 11 | `npm test` (no PostgreSQL), V1 fix | `ca69577` tree | 1938 | 1884 | 0 | 54 | Pass (135 s) |
| 12 | `VET_PG_TEST_URL=… npm run test:storage-guard`, V1 fix | `ca69577` tree | 2042 | 2040 | **1** | 1 | **Fail:** `HA-04 e2e (PostgreSQL + nginx)` asserted "a session hashed to replica A". This is an unfiled flake (V9), not this round's code. The file alone then passed 3 of 3 times. |
| 13 | `VET_PG_TEST_URL=… npm run test:storage-guard`, rerun | `ca69577` | 2042 | 2041 | 0 | 1 | Pass (170 s). Storage write check passed (83342 records) |
| 14 | `VET_PG_TEST_URL=… npm run test:archive` | `ca69577` | 19 | 19 | 0 | 0 | Pass (22 s) |
| 15 | Both replays again | `ca69577` | 36 and 24 cases | all | 0 | | PASS, PASS |
| 16 | `node scripts/audit-gate.js` | `6a1981b`, `ca69577` | | | | | PASS: no unallowlisted high or critical advisories |
| 17 | `git diff --check r22/plan...HEAD` | `6a1981b`, `ca69577` | | | | | Clean |
| 18 | `actionlint` | `6a1981b`, `ca69577` | | | | | Clean |

**Notes on the runs:**
- **Skips.** The 54 skips in runs 2 and 11 are the 53 PostgreSQL-only tests plus #251's opt-in load test. The single skip in the PostgreSQL runs is that opt-in load test (`VET_EVAL_LOAD_LOOPS`).
- **Counts.** Runs 11 to 13 have 4 more tests than runs 2 to 5: V1's 4 new tests.
- **Code identity.** Runs 11 and 12 ran on the working tree that became `ca69577`, which has the same code.
- **Reruns.** Run 12's failure is not a filed flake, so the suite rerun (run 13) is reported as a rerun rather than hidden. See V9.
- **Leftover directories.** `vetscribe-eval-*` directories in the system temp directory stayed at the same 26, all from before this session, across every run. The only exceptions were the V1 red runs, whose leftovers were removed.

## Behaviour digests

The digests were computed with `clinicalBehaviorDigest()` and `rxBehaviorDigest()`, with `main` in a detached worktree. Neither digest changed, as expected.

| Digest | `main` `9e2d15f` | `6a1981b` and `ca69577` |
| --- | --- | --- |
| Clinical | `de58dd649d457324f2c3511ccf1bc6ce6011b39e68b41039ff68ef3ff9183309` | same |
| Rx | `d647f34b4304670488684e7c0d3956ea098f71539adb4fcf669e56e9a2cbe3df` | same |

The scored replay output is also unchanged. The SHA-256 of each report's `cases` and `totals` is `ef6683b2d54a96d4…` in every run measured:
- `main`;
- integration with `VET_EVAL_PREWARM` 0, 4 and 8;
- a corrupted compile cache and a read-only one;
- Linux.

## Mutation checks

Each production change was reverted locally, without committing, and its tests were run. The tree was restored after each check.

| Item | Mutation | Tests run | Result |
| --- | --- | --- | --- |
| #267 | `validPid` drops `pid > 0` | the three `nonpositive-pid-lock` files and `local-lock-unit` | **Red, 4 of 12:** both units, the integration test and the e2e |
| #267 | Restore the old liveness rule (dead unless `EPERM`) | same | **Red, 3 of 12:** both units and the integration test, on the PID beyond `pid_t` (`ERR_INVALID_ARG_TYPE`). The e2e plants only a negative PID, so it stays green. |
| #249 | Remove the sweep's `recent.delete(key)` | the three `audit-tracker-eviction` files | **Red, 7 of 10**, at all three levels |
| #249 | Remove the hard cap (`while (false)`) | same | **Red, 3 of 10:** the hard-cap unit, the settings and metrics unit, and the e2e (cap 8) |
| #251 | `DEFAULT_PREWARM = 0` | `eval-worker-pool`, `eval-replay` | **Red, 2 of 13:** the default unit test and the AC4 e2e |
| #251 | `DEFAULT_PREWARM = 0`, AC5 at 160 busy loops | `VET_EVAL_LOAD_LOOPS=160 node --test test/eval-replay-load.test.js` | **Red:** `Eval replay "first" exceeded its 170000 ms deadline … last stage: case 22/36`. Unmutated: **pass, case 29 in 81.9 s**. |
| V1 | Drop the SIGINT and SIGTERM handlers | `eval-interrupt-cleanup` | **Red, 2 of 4:** both e2e tests |
| V1 | Make the worker's `mkdtemp` asynchronous again | same | **Red in 2 of 3 runs:** the Ctrl-C e2e. It is a race, so it is not red in every run. |

## #251 measurements

Each row is one CLI replay with `VET_EVAL_TIMINGS=1`, from [evidence/h2h.mjs](evidence/h2h.mjs). The values are medians per case, in ms.

| Where | Tree | Busy loops | Wall (s) | Case | `workerMs` | `workerLoadMs` | `workerBootMs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| macOS, 10 cores | `main` | 0 | 17.6 | 457 | 438 | 391 | not reported |
| macOS | integration | 0 | 7.2 | 113 | 79 | 15 | 602 |
| macOS | `main` | 8 | 26.0 | 670 | 649 | 596 | not reported |
| macOS | integration | 8 | 10.2 | 90 | 65 | 0 | 863 |
| macOS | integration, `PREWARM=0` | 0 | 16.6 | 436 | 407 | 376 | 384 |
| macOS | integration, `PREWARM=8` | 0 | 8.8 | 107 | 79 | 0 | 848 |
| Linux container, `--cpus=4` (a CPU quota) | `main` | 0 | 14.5 | 381 | 365 | 316 | not reported |
| Linux, `--cpus=4` | integration | 0 | 6.9 | 155 | 102 | 0 | 552 |
| Linux, `--cpus=4` | `main` | 8 | 68.0 | 1814 | 1713 | 1483 | not reported |
| Linux, `--cpus=4` | integration | 8 | 40.9 | 1003 | 594 | 0 | 1796 |

**Case 29 (`test/eval-replay-load.test.js`):**

| Where | Loops | Integration | `main` or `PREWARM=0` |
| --- | ---: | --- | --- |
| macOS, 10 cores | 160 (16 per core) | Pass, 81.9 s | Fails at case 22 of 36 (170 s) |
| Linux, 4 pinned cores (`--cpuset-cpus=0-3`) | 64 (16 per core) | Pass, 79.8 s | |
| Linux, 4 pinned cores | 32 | Pass, 43.5 s | |
| Linux, `--cpus=4` quota on 10 visible CPUs | 64 | **Fails at case 24 of 36** (170 s) | `main` fails at case 10 of 36 |
| Linux, `--cpus=4`, unloaded | 0 | Pass, 17.8 s | |

**Memory.** Peak RSS of one replay's workers, sampled every 100 ms:

| `VET_EVAL_PREWARM` | Workers at peak | Total | One worker |
| ---: | ---: | ---: | ---: |
| 0 | 1 | 184 MB | 184 MB |
| 4 (default) | 5 | 874 MB | 188 MB |
| 8 | 9 | 1495 MB | 186 MB |

Case 29 runs two replays at once, so it peaks at about 1.75 GB with the default, or about 3 GB at 8.

## How to read #251's AC4

**As written,** AC4 is met only because #251 changed what `workerLoadMs` means. Before, it was the worker's own process start and module load. Now it is the start-up the case waited for. The median of the new measure falls from 391 ms to 15 ms quiet, and from 596 ms to 0 ms under 8 loops. The quantity AC4 was written about is now reported as `workerBootMs`, and it does not fall at all. It rises under contention, because several workers boot at once: 391 ms becomes 602 ms quiet, and 596 ms becomes 863 ms under 8 loops.

**In spirit,** AC4 is met. AC4 came from round 21's V2 finding that case 29's margin was thin because start-up was on every case's critical path. That wait is now gone:
- the replay's wall time is 2.4 to 2.6 times shorter on macOS, and 1.7 to 2.1 times shorter in the Linux container;
- AC5 holds at 16 loops per core on 10 macOS cores and on 4 pinned Linux cores.

The total CPU is unchanged, so part of the gain under saturation comes from holding more runnable processes, not from doing less work. Under a CFS CPU quota, AC5 at 64 loops still fails, although it gets further than `main` (V2).

**Recommendation:** tick AC4 with this caveat in the closing comment, and file V2.

## Points the coordinator asked us to judge

- **#251, per-case isolation.**
  - Every case gets a new process (`fork`) and a new `mkdtemp` directory. A worker receives exactly one case (`process.once('message')`) and exits after it.
  - A spare loads its modules before its directory is seeded. This is safe: the scored output hash is identical with and without pre-warming, and also on `main`. `251 integration: pre-warmed cases each get a fresh worker and directory, and no state crosses cases` checks this directly.
  - The compile cache holds only V8 code cache for module sources, keyed by content, so it carries no state between cases.
- **#251, compile-cache location.**
  - The cache is created by `mkdtemp(os.tmpdir()/vetscribe-eval-cache-)` and removed at the end of the run, or by V1 on interrupt. The storage guard stays green (runs 5 and 13).
  - A `NODE_COMPILE_CACHE` set by the caller is used as given, which is the caller's choice.
  - A cache with 400 entries overwritten with random bytes and the rest truncated: PASS with the same hash. A read-only cache: PASS with the same hash.
- **#251, memory.** Each worker uses about 185 MB (see the table above). The developer's F3 says "about 100 MB per loading worker", which understates it (V3).
- **#251, nits F1 to F3.**
  - **F1** is understated: a Ctrl-C leaves every spare's directory, not "at most one empty directory". It is fixed here as V1.
  - **F2** stands, as V2.
  - **F3** stands, with corrected numbers, as V3.
- **#251, `VET_EVAL_PREWARM`.**
  - 0 and 8 work.
  - These values fail closed before any case runs, with exit 1 and the CLI's generic configuration error: `9`, `-1`, `x`, `" 4"`, `1.5` and `08`.
- **#251, a crash before or during a case.**
  - Killing the newest worker, a spare, 2 s into a run is replaced cleanly: 36 of 36 pass, and nothing is left behind.
  - A worker killed during its case is `worker_failed` and is not retried (an existing integration test).
- **#251, a case that hangs.** The 30 s per-case replay timer still applies once the slot is taken, and the #265 group-kill budget is unchanged (`265 integration` tests, green).
- **#249, the MCP server keeps `createAudit`'s defaults.** Accepted. The defaults are bounded (10,000 keys × at most `threshold + 1` stamps), and keys drain on later calls. The MCP server has no metrics scrape, so a fully quiet MCP process keeps its expired keys until its next call, at most 10,000 keys (about 25 MB of heap at one stamp a key, measured in the burst probe).
- **#249, a cap eviction drops a live window.** Confirmed and documented (clarify C7). A session at exactly the threshold (20 reads), evicted at cap 2, gets 0 alerts on its 21st read; with no cap it gets 1. This is reachable only above `VET_AUDIT_TRACKER_MAX_KEYS` concurrently active keys. A client can already avoid per-session alerts by rotating sessions, so this adds no new way to evade them. It is a nit, except at cap 1 (V4).
- **#249, calls without a sessionId share one key.** Confirmed: 21 reads with no session id, from different callers, raise one `bulk_reads`. This was true before the round (V6).
- **#249, settings and metrics.**
  - `VET_AUDIT_WINDOW_MS` and `VET_AUDIT_TRACKER_MAX_KEYS` use `positiveIntEnv`, are strict and stop start-up. They are documented in `.env.example` and `docs/devops/metrics.md`.
  - They are not in `ENV_LIMITS`, which matches clarify C9 and `test/strict-env.test.js`.
  - `vet_audit_tracker_evictions_total`'s only label is `reason` (`expired`, `capacity`). `vet_audit_tracker_keys` has no labels. No session value appears in a label.
- **#249, edge cases** ([evidence/probe-249.mjs](evidence/probe-249.mjs)).
  - **100,000 sessions in a burst:**
    - 10,000 keys, 10,000 stamps, 90,000 capacity evictions;
    - at most 2 keys visited per call;
    - 782 ms in total, with the slowest call taking 2.2 ms;
    - heap +25.5 MB;
    - after the window passes, 313 calls drain the backlog.
  - **Clock going back an hour:** stamps from the "future" sit at the head and stop the sweep. Keys behind them stay until the clock catches up: 100 keys become 101 after 2 s, with 0 expired evictions. The cap still bounds this (V5).
  - **Cap 1:** see V4.
- **#267, PID reuse.** If a dead holder's PID is reused, the holder looks alive and the lock is kept. This fails safe: `ARCHIVE_LOCKED` until the reusing process exits. It was true before the round.
- **#267, Windows ESRCH.** Not verified here. Node's `process.kill(pid, 0)` on Windows reports `ESRCH` for a missing process. If it reported anything else, the new rule counts the holder as alive, so it fails safe (V7).
- **#267, the stricter "only ESRCH is dead" rule.** Agreed. It also closes the PID-beyond-`pid_t` path (`ERR_INVALID_ARG_TYPE`, which used to read as dead), and the mutation check proves the tests cover it.
- **#267, edge cases.**
  - PID 1, owned by root, gives `EPERM`, which reads as alive: protected.
  - A record with no host is never reclaimed. This is #266's design.
  - A host name that differs only in case is not this host: protected.
  - PIDs above the OS maximum but within `pid_t` (99,999 to 2³¹−1 on macOS) give `ESRCH` and are reclaimed. This is correct, because no process can hold them (V8).
  - PIDs of 2³¹ and above give `ERR_INVALID_ARG_TYPE` and are protected.

## Review against the acceptance criteria

| Item | AC | Met | Unit | Integration | E2E | Validator evidence |
| --- | --- | --- | --- | --- | --- | --- |
| #267 | AC1 (`pid <= 0` is malformed) | Yes | yes | yes, with a child contender | yes, `openCheckpoint` and `runArchiveCycle` | mutation 1 red at all levels |
| #267 | AC2 (a dead positive PID is reclaimable) | Yes | yes | yes | yes | |
| #267 | AC3 (other records unchanged, `ARCHIVE_LOCKED`) | Yes | yes | yes | yes | EPERM, no host, host case: probes |
| #267 | AC4 to AC6 | Yes | | | | Spec Kit set complete; no API change |
| #249 | AC1 (bounded eviction) | Yes | yes | yes, through real tools over HTTP | yes, `node server.js` and `/api/metrics` | burst probe; mutations 1 and 2 red |
| #249 | AC2 (thresholds unchanged; boundary and quiet period) | Yes | yes | yes | yes | |
| #249 | AC3 (the three levels) | Yes | 8 | 1 | 1 | |
| #251 | AC1 (bounded strategy under load) | Yes | yes | yes | yes, opt-in | AC5 runs |
| #251 | AC2 (coverage, determinism, clean-up on every failure path) | **Yes after V1** | yes | yes | yes | Before V1, an interrupted CLI left the spares' directories and the cache behind |
| #251 | AC3 (the three levels) | Yes | | | | |
| #251 | AC4 (start-up falls by half) | As worded only | | | | See "How to read #251's AC4" |
| #251 | AC5 (16 loops per core) | Yes (10 macOS cores; 4 pinned Linux cores) | | | yes, opt-in | Fails under a CFS quota (V2) |

## Findings

| ID | Severity | Bug | Evidence | Fixed here or to file | Proposed issue and acceptance criteria |
| --- | --- | --- | --- | --- | --- |
| V1 | **Important** | #251 | An interrupted eval run leaks the pre-warm workers' temp state, against AC2 ("clean up … temporary artifacts on every failure path") and the doc's "Spares are killed and their directories removed".<br>• **Ctrl-C** (SIGINT to the process group) kills the spares before their orphan clean-up, leaving 4 spare `vetscribe-eval-*` directories, the running case's directory and the run's 10 MB `vetscribe-eval-cache-*`. `main` leaves only the case's directory.<br>• **SIGTERM** to the CLI leaves the case directory and the cache.<br>Red: `evidence/v1-red.log`. | **Fixed here** (`1880629` red, `ca69577` green).<br>• `scripts/eval.js` handles SIGINT and SIGTERM: `launcher.abortSync()` SIGKILLs every live worker, taken or spare, removes every case directory and the cache, then exits 130 or 143 with no report.<br>• Directories and the cache are created synchronously, so no signal can arrive between creating a directory and tracking it.<br>• 1 unit, 1 integration and 2 e2e tests; docs updated.<br>• Mutations red. Full suites pass (runs 11 and 13). | n/a |
| V2 | Nit (informational) | #251 | Pre-warming hides start-up but does not reduce it. `workerBootMs` rises under contention (391 to 602 ms quiet; 596 to 863 ms at 8 loops). Under a CFS CPU quota (`docker --cpus=4`, 10 visible CPUs), case 29 at 64 loops still misses its 170 s budget (case 24 of 36). It passes on 4 pinned cores (79.8 s). This extends the developer's F2. | To file | **"Eval case workers pay the full agent SDK start-up for every replay case"**<br>• AC1: the median `workerBootMs` falls by at least half, without changing `clinicalBehaviorDigest()` or the one-process-per-case isolation.<br>• AC2: case 29 passes at 16 loops per core under a CPU quota (`docker --cpus=4`).<br>• AC3: unit, integration and e2e coverage. |
| V3 | Nit (docs) | #251 | Each loading worker is about 185 MB, not "about 100 MB" (developer F3). One replay peaks at about 0.87 GB with the default and 1.5 GB at 8; case 29 runs two replays. | To file, or fold into V2 | **"Document eval pre-warm memory (about 185 MB per worker) and pick a default for small runners"**<br>• AC1: `docs/devops/eval-suite.md` states the per-worker and peak memory.<br>• AC2: the default `VET_EVAL_PREWARM` is justified for a 4-vCPU, 16 GB runner, or follows `availableParallelism()`.<br>• AC3: a test pins the default rule. |
| V4 | Nit | #249 | The read and mutation windows share one key cap. At `VET_AUDIT_TRACKER_MAX_KEYS=1` (the documented minimum), a session that interleaves reads and mutations evicts its own windows and never alerts: 0 alerts against 35 at the default cap. More generally, a capacity eviction resets a live window, which delays its alert (clarify C7). | To file | **"Tool anomaly tracker: a small key cap can silence an active session's alerts"**<br>• AC1: the minimum cap is at least 2 keys per kind, or the cap applies per kind.<br>• AC2: a cap eviction prefers expired or least-recently-alerting windows. (The key just touched is already never evicted.)<br>• AC3: unit, integration and e2e coverage. |
| V5 | Nit | #249 | A clock that goes backwards leaves "future" stamps at the head of the map, which stops the sweep. Expired keys behind them stay until the clock catches up; the cap still bounds this. Counting was the same before the round (clarify C8). | No issue: documented, and bounded by the cap | n/a |
| V6 | Nit (pre-existing) | #249 | Tool calls without a `sessionId` share one window (`read:undefined`), so unrelated sessionless callers add up to one `bulk_reads` alert. | To file | **"Anomaly tracker pools sessionless tool calls into one window"**<br>• AC1: sessionless calls are keyed by source and actor, or never counted together.<br>• AC2: no session or actor value appears in a metric label.<br>• AC3: unit, integration and e2e coverage. |
| V7 | Nit | #267 | Windows `ESRCH` was not verified; the rule fails safe, keeping the lock. | No issue, unless Windows support is planned | n/a |
| V8 | Nit | #267 | A PID above the OS maximum but within `pid_t` is reclaimed as dead (`ESRCH`). This is correct, because no process can hold it. | No issue | n/a |
| V9 | Nit (test, not this round's code) | HA-04 | `test/ha04-replica-chat-e2e.test.js:161` tries 6 new sessions to find one homed on replica A. With 2 replicas it fails about 1 time in 64 (0.5⁶). It failed in run 12 and passed in runs 3, 4, 5, 13 and 3 runs of the file alone. | To file | **"Flaky test: HA-04 replica e2e finds no session homed on replica A in six tries"**<br>• AC1: the test finds a session on A deterministically, or with a bounded failure probability below 1e-9.<br>• AC2: the failover assertions are unchanged.<br>• AC3: 200 runs of the file with 0 failures. |

There are no blockers.
