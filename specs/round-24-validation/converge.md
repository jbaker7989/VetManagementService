# Round 24 independent validation (Claude)

**Branch:** `r24/integration`, from `r24/plan` (`1c6fd50`).
**Items:** #294, #293 and #292.
**Integrated head (validated):** `c22d751`. No validation fixes were needed then, so this record was the only commit on top. After the round 20 merge (`2e9fe16`), V8 added `dc62b8a` (the owner's #322), `6d034af` (red) and `10bc866` (fix).

**Verdicts:**
- **#294:** accept. Every legacy-parser refusal has no `cause` and keeps only a numeric position. No other `cause` in the legacy paths can carry source text. Low finding V4 and the pre-existing nit V5 are below.
- **#293:** accept. Rerunning the import is still safe: concurrent runs and reruns after a kill always end `imported` or `already_imported`. Removal happens only under the lock and only for directories older than 1 h, and the output is a count with no paths. Nits V1 and V2 are below. V3 is a note.
- **#292:** accept. The docs match the code. The nits the developer recorded are confirmed (V6). A later CI run on PR #315 found the documented leftover set was wrong after a hard kill (V8). That is now fixed on this branch, together with `dc62b8a`; see "PR #315 CI follow-up (V8)".

## Merge record

Each branch was merged with `git merge --no-ff`, in the plan's order. There were **no conflicts**. Git auto-merged `lib/storage/legacyImport.js`:
- #294 changed `legacyInvalid`, added `parsePosition`, and changed `parseCollection`, `parseChanges` and their call in `readLegacyStorage`.
- #293 changed `retainLegacySources` (to use `STAGING_PREFIX`) and added `isStaleStaging`, `sweepStaleStaging` and `staleStagingReport` after it.

The hunks don't touch each other. I read the merged file: both behaviours are there and nothing is duplicated.

| Order | Branch | Tip | Merge commit | Conflicts |
| ---: | --- | --- | --- | --- |
| 1 | `r24/294-parser-cause-redaction` | `5c03c91` | `cd4b666` | none |
| 2 | `r24/293-stale-staging-dirs` | `dbeb1d7` | `9151784` | none (`lib/storage/legacyImport.js` auto-merged) |
| 3 | `r24/292-eval-windows-docs` | `729838b` | `c22d751` | none |

**Round 20 overlap (not merged).** `git merge-tree --write-tree` of `c22d751` with `r20/integration` (`44ada9f`, which contains `main` `a8fac50`) and with `r20/193-model-data-governance` (`f9f7561`) is **clean**. In the trial tree, round 20's `docs/devops/eval-suite.md` edits merge with #292's new "Platform notes (#292)" subsection, which sits before "Recording captures (#40)". No round 20 branch touches the legacy import files, `scripts/eval.js` or `test/helpers/evalReplay.js`. The one conflict seen, `r20/182` against `docs/devops/production-runbook.md`, comes from round 23 and is already recorded as round 23's V8. Round 24 doesn't touch that file.

## Commands and counts

**Environment:**
- macOS with 10 cores and Node v24.20.0.
- **Host load was very high.** Round 20's validator, other sessions' full suites and about ten other test PostgreSQL containers ran alongside this validation. Without my busy loops, the load average was 30 to 59 during runs 3 to 6 and 10 to 14 during runs 7 and 8 (`uptime` is recorded beside each run in the notes).
- **PostgreSQL:** a throwaway `postgres:16` (16.15) on a random `127.0.0.1` port.
  - The password came from `openssl rand -hex 16`. It was kept in a mode-600 scratch file outside the repository and never committed. I grepped every log for it before copying evidence: no match. The file was deleted at the end.
  - TLS was enabled with CI's `ALTER SYSTEM` steps, and `SHOW ssl` returned `on`.
  - The container was removed afterwards.
- **Load:** 8 busy loops from `specs/265-eval-replay-load/evidence/load-profile.mjs`.
- **Output:** summary lines are in [evidence/gates.log](evidence/gates.log).

| # | Command | SHA | Tests | Pass | Fail | Skip | Result |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `npm ci` | `c22d751` | | | | | Pass: 0 vulnerabilities (4 s) |
| 2 | `npm test` (no `VET_PG_TEST_URL`) | `c22d751` | 1985 | 1930 | 0 | 55 | **Pass** (194 s, load 17 rising to 59) |
| 3 | `VET_PG_TEST_URL=… npm test`, no added load (load 53 falling to 37) | `c22d751` | 2089 | 2085 | **3** | 1 | **Fail (239 s):** `HA-03 e2e` (survivor not ready), `HA-03 integration` (`fenced` in round 1) and `265 integration: an aborted test kills the replay` (grandchild still alive after 1 s). **Rerun once** of those three files: 13 of 13 pass (load 29) |
| 4 | `VET_PG_TEST_URL=… npm test`, 8 busy loops (load 30 rising to 50) | `c22d751` | 2089 | 2086 | **1** | 1 | **Fail (389 s), plus 1 cancelled:** `HA-03 e2e` (#242's test), and `251 end-to-end … pre-warmed workers` timed out at 170 s. **Rerun once** of those two files under 8 busy loops (load 53 to 60): 9 of 9 pass, and the #251 test took 37.8 s |
| 5 | `VET_PG_TEST_URL=… npm run test:storage-guard` (load 56 falling to 33) | `c22d751` | 2089 | 2081 | **6** | 1 | **Fail (416 s), plus 1 cancelled.** Storage write check passed (88080 records). Failures: HA-02 e2e, HA-03 e2e, HA-04 e2e, HA-04 integration, `#209 e2e AC1` (server did not start in time) and `mcp-approval` TTL. The cancelled test was #251's pre-warmed e2e |
| 5b | the same, **rerun once** (load 22 rising to 51) | `c22d751` | 2089 | 2078 | **4** | 1 | **Fail (609 s), plus 6 cancelled** (PostgreSQL contract timeouts). Storage write check passed (88498 records) |
| 5c | `node --test` on the union of 5 and 5b's failing files (10 files) | `c22d751` | 61 | 59 | 2 | 0 | HA-02 e2e and HA-03 e2e failed again at load 37 to 29 |
| 5d | **control:** HA-02 e2e and HA-03 e2e files on `main` `a8fac50` and on `c22d751` (load 17 to 11) | both | 3 + 3 | 3 + 3 | 0 | 0 | **Pass on both.** The failures come from host contention, not round 24 |
| 5e | `VET_PG_TEST_URL=… npm run test:storage-guard`, third run (load 11 rising to 14; my probes overlapped it) | `c22d751` | 2089 | 2087 | **1** | 1 | **Fail (178 s):** `HA-03 integration` `fenced` (V7). Storage write check passed (88743 records) |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `c22d751` | 36 cases | 36 | 0 | | PASS: capture 100.00%, safety 100.00% |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `c22d751` | 24 cases | 24 | 0 | | PASS: every Rx count passed |
| 8 | `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser` | `c22d751` | 64 | 64 | 0 | 0 | Pass (24 s) |
| 9 | `npm run test:docker` | `c22d751` | 31 | 31 | 0 | 0 | Pass (186 s) |
| 10 | `VET_PG_TEST_URL=… npm run test:archive` | `c22d751` | 19 | 19 | 0 | 0 | Pass (23 s) |
| 11 | `node scripts/audit-gate.js` | `c22d751` | | | | | PASS: no unallowlisted high or critical advisories |
| 12 | `git diff --check r24/plan...HEAD` | `c22d751` | | | | | Clean |
| 13 | `actionlint` | `c22d751` | | | | | Clean |

**Notes on the runs:**
- **No failure is in round 24's area.** None of the failing tests runs the legacy import parsers, the staging sweep, the import lock or `replayProcessGroup` (#292's change is a refactor with identical POSIX behaviour). Every failing test passed in at least one other full run or rerun on the same SHA. Every round 24 test passed in every full run: 10 for #294, 12 for #293 (including the PostgreSQL one) and 3 for #292.
- **Reruns beyond "once".** The brief allows one rerun of a filed flake. I went further than that for the storage guard: it is the CI gate, and both of its first runs coincided with load averages of 45 to 59 from other sessions. Run 5d is the control that shows the failing HA tests pass on both `main` and the integration head once the host is quieter. CI on a clean runner should be the deciding signal. If it is red, it should be treated as a flake only when the failure is one of the tests listed here.
- **Filed flakes these match:** #242 (HA-03 e2e), #301 (HA-04 e2e), and the closed #251 (the replay outer timeout under suite load). Unfiled ones are in V7.
- **Skips.** The 55 skips in run 2 are the PostgreSQL-only tests plus #251's opt-in load test (`VET_EVAL_LOAD_LOOPS`). The single skip in the PostgreSQL runs is that opt-in test.
- **#251's speed-up (case 29).** It took 39.1 s in run 2, 48.8 s in run 3 (load around 45) and 70.2 s in run 4 (8 busy loops on a host already at load 30 to 50). It took 33.5 s in run 5e. Round 23 measured 30.5 s quiet and 36.9 s loaded. The background load here was far heavier and uncontrolled, so this isn't a comparison. All of these are well inside the 170 s deadline. #251's separate pre-warmed-worker e2e test did hit its 170 s timeout at load around 50 (runs 4, 5 and 5b), and passed in 37.8 s to 92 s otherwise.

## Behaviour digests

I computed both digests with `clinicalBehaviorDigest()` (`lib/eval/clinicalReport.js`) and `rxBehaviorDigest()` (`lib/rx/behavior.js`), with `main` in a detached worktree. As expected, neither changed.

| Digest | `main` `a8fac50` | `c22d751` |
| --- | --- | --- |
| Clinical | `de58dd649d457324f2c3511ccf1bc6ce6011b39e68b41039ff68ef3ff9183309` | same |
| Rx | `d647f34b4304670488684e7c0d3956ea098f71539adb4fcf669e56e9a2cbe3df` | same |

## Mutation checks

I applied each mutation to the working tree at `c22d751`, ran the item's tests (with PostgreSQL for #293), and reverted with `git checkout`. Nothing was committed. Counts are in [evidence/mutations.log](evidence/mutations.log).

| Item | Mutation | Tests run | Result |
| --- | --- | --- | --- |
| #294 | `legacyInvalid` takes `cause` again, and both parsers pass the `SyntaxError` (`cause: parserError`) | `test/legacy-parser-cause-294-{unit,integration,e2e}.test.js` | **Red:** 9 of 10 fail (5 unit, 3 integration and the uncaught-print e2e). The one that passes is the migrate command's closed-code e2e, which is regression coverage (the developer's red log shows the same) |
| #293 (a) | Remove the sweep and the report: both `sweepStaleStaging` calls in `scripts/migrate-legacy-json.js` return `{ found: 0 }` | `test/legacy-stale-staging-293-{unit,integration,e2e}.test.js` | **Red:** 7 of 12 fail: every integration test (including PostgreSQL) and the e2e. The 5 unit tests call the lib helpers directly, as expected |
| #293 (b) | Removal outside the lock: the sweep with `remove: true` moved to before `acquireImportLock` | same | **Red:** 3 of 12 fail: both held-lock refusal tests (SQLite and PostgreSQL) and the waiter test. Each finds an orphan removed while another holder had the lock |
| #293 (c) | No lock at all (a no-op handle) | the integration and e2e files, `cycle1-review` and `legacy-retention-provenance-250-e2e` | **Red:** 4 of 17 fail, including the kill-then-rerun test. Note that the existing four-way concurrency test in `cycle1-review` still passes, because the in-transaction decision already serialises the outcome. The lock protects the sweep, not the outcome |
| #292 | `replayProcessGroup` returns the POSIX group on `win32` (`posix = true`) | `test/eval-windows-limitation.test.js` | **Red:** 2 of 3 fail (the unit and the emulated-win32 integration). The e2e pins the hard-kill leftovers and the doc text, which this mutation doesn't change |

## Points the brief asked me to judge

The probe scripts are in `evidence/probes/`, and their output is in `evidence/probe-293.log` and `evidence/probe-294.log`. All of them use the synthetic fixture or generated synthetic records.

### #293 lock and sweep

| Probe | SQLite | PostgreSQL |
| --- | --- | --- |
| 4 CLI imports at once | 1 `imported`, 3 `already_imported`, all exit 0; 1 retained copy, no staging left | the same |
| Rerun 1 s after a SIGKILL mid-retention | `imported` after waiting 4.1 s for the dead lease to lapse | `imported` in 0.15 s (the advisory lock went with the session) |
| Rerun 5 s after the kill | `imported` in 0.18 s | `imported` in 0.15 s |
| Rerun 7 s after the kill | `imported` in 0.19 s | `imported` in 0.21 s |
| A real import whose retention takes about 12 s (each copy delayed 4 s, asynchronously), with a second run 1.5 s in | Second: `refused (IMPORT_IN_PROGRESS)`, exit 2, after 6.2 s, with nothing written. First: `imported`. One retained copy, no staging left | the same |
| The first import holds its SQLite **write transaction** for 9 s (`beforeCommit` hook); a second CLI run starts inside it | Second: `failed (STORAGE_BUSY)`, exit 1, after 5.5 s (the `busy_timeout` on its `acquireLock` write). First: `imported`, 2 patients, 1 retained copy. **Clean, but not `IMPORT_IN_PROGRESS`** (V1) | n/a (the advisory lock isn't a write) |

- **Re-running the import is safe: confirmed.** Every concurrent run and every rerun after a kill ended `imported` or `already_imported`, or with a clean refusal. Nothing partial was ever left behind.
- **Removal is only under the lock, and only past 1 h: confirmed** by the code, by mutations (b) and (c), and by the edge cases below.
- **The output is a count with no paths: confirmed.** The e2e test asserts it, and the edge-case run below prints only `found 1 stale staging directory older than 1h (removed 0); delete the backup directory's .legacy-import-staging-* entries once no import runs`.
- **How realistic V1 is.** A synthetic import of 50,000 patients plus 50,000 visits commits in 0.29 s, with the transaction open for 0.24 s (`evidence/probes/bigimport.mjs`). A write transaction longer than the 5 s busy timeout would need millions of records. That is far beyond any pre-#15 JSON clinic.
- **Low: direct `store.importLegacyJson` callers don't take the lock (confirmed; V3).** The only callers are the migrate command and `lib/eval/seed.js`, which seeds a fresh per-case temporary directory with no orphans. The 1 h age is the guard for anything else.
- **Low: a delayed SQLite lease renewal can let a waiter in early (confirmed by reading the code; V1).** `renew()` goes through the same in-process `serialize` queue as the import's own reads and writes. So the lease can lapse while the holder runs a transaction longer than 5 s. Then the waiter is either blocked by that same write lock (the probe above) or, after a long read only, gets in. Even then, it removes only directories older than 1 h, and the import decision is remade inside the write transaction.

### #293 edge cases

| Probe | Result |
| --- | --- |
| Orphan younger than 1 h | Not counted and not removed (integration test, and the probe's `young` entry) |
| Symlink named `.legacy-import-staging-*` pointing at an old directory outside | Not counted. The link and its target's contents are kept |
| A file named `.legacy-import-staging-*` | Not counted, and kept |
| An old staging directory with an unreadable (mode 000) subdirectory | Counted, but `rm` fails, so the run prints `found 1 … (removed 0)`, exits 0 and imports. No name or path is printed |
| An old staging directory nested in a subdirectory of `backups/` | Not counted, and kept |
| `backups/` itself without read permission (mode 0300) | **Import and dry run both fail with `failed (EACCES)`, exit 1.** On `main` `a8fac50`, the same directory gives `imported` and `would_import` (V2) |
| Two imports at once on SQLite and on PostgreSQL | See the table above |

### #294 causes and edge cases

- **No `LEGACY_INVALID` has a `cause`:** confirmed in `legacyInvalid` and at every call site, including the validator and duplicate-id paths.
- **Every other `cause` in the legacy paths is safe:**
  - `markerInvalid(error)` keeps only an `lstat` error (code, syscall and path), and an invalid marker value is refused with no cause.
  - The history scan (`HistorySourceRefusal`, and `lib/legacyHistoryImport.js`'s row classifier) keeps only closed codes. Its `JSON.parse` failures become `malformed_json` or `truncated_tail` with no message.
  - `checkStoredIdentifiers` drops its parse errors.
  - `store.importLegacyJson` throws only `LegacyImportRefusal` (a closed code) or storage errors.
  - `scripts/migrate-legacy-json.js` creates no causes and prints only closed codes.
  - **There's no zod in these paths.** `validateStoredCollection` (`lib/storedRecords.js`) throws only fixed strings such as `Invalid patient record`. That is the "zod error on a valid JSON shape" case: valid JSON with a wrong type and an extra key holding the canary gives `Invalid patient record`, with no position and no canary.
- **`lib/storage/errors.js` keeps raw driver errors as `cause` (confirmed, low; V4).** These can hold paths or connection details, but never legacy source text: the parsers run before any authority is opened.

| Probe (`evidence/probes/p294.mjs`) | Result |
| --- | --- |
| Parser error with no position (V8's token form, which quotes the source) | `{ file: "patients.json" }` only. No cause, no canary, no parser text |
| Empty file; whitespace only; a UTF-8 BOM before `[]` | Refused, `{ file }` only (the BOM fails safe as `SOURCE_INVALID`) |
| A 10 MB single line with a positioned error near the end | `{ file, offset: 10485787, line: 1, column: 10485788 }`, in 35 ms. No canary |
| A 10 MB single line with a token-form error | `{ file }` only, in 26 ms |
| A 10 MB change-log line, bad and good | Bad: `{ file: "changes.jsonl", line: 1 }`. Good: parsed |
| Non-UTF-8 bytes outside a string | Refused, `{ file }` only, no canary |
| A non-UTF-8 byte (Latin-1 `é`) **inside** a string value | **Parsed and accepted, with the byte replaced by U+FFFD** (`"Ren�e …"`). This is pre-existing and outside #294 (V5) |
| Valid JSON with the wrong shape, an object instead of an array, or a duplicate id | Fixed validator messages, no position, no canary |
| A CRLF change log | Parsed |

### #292 docs against the code

- **`replayProcessGroup` is identical to the old inline logic on POSIX.** It uses `detached: true`, kills `-pid` and reaps the group. On `win32` it uses the PID only. `killGroup` and the reap use it.
- **"A spare removes its own directory and exits once the CLI is gone":** true. `lib/eval/worker.js` registers `process.once('disconnect')`, which calls `orphaned()` when no case has started yet. That removes a `vetscribe-eval-*` directory directly under `os.tmpdir()`, then exits.
- **"The worker running a case finishes that case first":** true. `started` is set, so `disconnect` does nothing. The case runs to its `finally` (its sends fail silently into `catch`), then `process.disconnect()`. The case timeout lives in the CLI's pool.
- **"The running case's `vetscribe-eval-*` directory and the run's `vetscribe-eval-cache-*` compile cache are left behind":** true. Only `slot.dispose` and `disposeSync` in the CLI process, and `cache.release` and `releaseSync`, remove them (`lib/eval/workerPool.js`).
- **"On Windows `os.tmpdir()` reads `TEMP`/`TMP`, not `TMPDIR`":** true of Node. `runReplay` sets only `TMPDIR`.
- **"Ctrl-C still cleans up; SIGTERM or a kill from another process does not":** consistent with Node on Windows. A console Ctrl-C raises a catchable `SIGINT`, while `process.kill` with any signal and `taskkill /F` terminate the process unconditionally. `scripts/eval.js`'s new comment says the same.
- **Confirmed nits (V6):** the `ReplayError` message still says "its process group was killed" on Windows, which the comment above `runReplay` records. Nothing sweeps a hard-killed Windows run's `%TEMP%\vetscribe-eval-*` directories, and the doc gives the operator steps.
- This was emulated with `process.platform` stubbed, not run on Windows. That matches the developer's evidence.

## PR #315 CI follow-up (V8)

**What CI saw.** Run 52329052469's rerun (Linux, PostgreSQL 16) failed the test at `test/eval-windows-limitation.test.js:106`, "292 end-to-end (AC3)". After a CLI-only hard kill, it found `vetscribe-eval-X83k7z`, `vetscribe-eval-dQbCzz` and `vetscribe-eval-cache-cJqu6z`: two case directories plus the cache. Both the doc and the test allowed at most the running case's directory.

**Cause 1: a pre-warmed spare dies on EPIPE (found here; fixed in `10bc866`).**
- **The mechanism.** `lib/eval/worker.js` checks `process.connected`, then sends `{ ready }`, then registers its `disconnect` clean-up. Suppose the CLI is SIGKILLed during a spare's last synchronous module evaluation (it loads about 2,300 modules). The spare's event loop hasn't run since then, so the channel's EOF is unread and `process.connected` is still `true`. The send then fails with EPIPE. With no callback and no `error` listener, that is an uncaught error: the spare exits 1 before `disconnect` fires, and leaves its directory.
- **Why there were two directories.** Spares are forked and keep loading while earlier cases run, so this can coincide with a running case.
- **Isolated proof.** A forked child, with its parent SIGKILLed during the child's synchronous start-up, reads `connected true` and exits 1 without clean-up. That was 3 of 3 runs on macOS and 2 of 3 in a Linux `node:24` container. With any async gap after the parent dies, the child reads `connected false` and cleans up.
- **On the real CLI, on Linux.** This used a `node:24` container capped at `--cpus=2`, with 8 busy loops, on `2e9fe16`, and a script mimicking the e2e test: SIGKILL at the first `case` stage, then wait up to 20 s for the worker group, then list the directories.
  - 16 of 20 runs left four empty spare directories.
  - In one of them, every worker had already exited, so all four spares had died without cleaning up. That is cause 1 for each pre-warmed spare.
  - In the other 15, the spares were still loading after 20 s, so the check ran too early to tell.
  - On this Mac (10 cores, 8 busy loops, 20 runs), the window never opened.
- **Deterministic test.** `292 integration (AC3): a pre-warmed spare whose CLI is killed just as it reports ready still removes its own directory` runs the real worker under the test-only seam `test/helpers/sendAfterParentDeath.mjs`. The seam holds the first `process.send` until the parent's death has reparented the worker, so the parent always dies between the `connected` check and the send.
  - It was red on `2e9fe16` and on `dc62b8a` ([evidence/v8-red.log](evidence/v8-red.log), together with the doc and comment checks below).
  - It is green on `10bc866`.
- **The fix.** The ready send has a callback, and the worker has a `process.on('error')` listener. A spare that hasn't started a case is orphaned: it removes its own directory under the existing safety rule, then exits. The `disconnect` listener is now registered before the send.
- **Mutations of the fix** (the spare test):

  | Variant | Result |
  | --- | --- |
  | Callback removed, listener kept | Pass |
  | Listener removed, callback kept | Pass |
  | Both removed | **Red** |

  Each half is enough on its own; both are kept.

**Cause 2: a finished case's directory awaits the CLI's removal (fixed by the owner's `dc62b8a`, PR #322).** `runCase` returns once the worker exits, then the CLI removes the directory with an async `rm`. A kill in between used to leave a finished case's directory. With `dc62b8a`, every case worker removes its own directory after closing its store, before it disconnects. This also covers the running case: after a hard kill, its worker finishes the case and then removes its directory.

**The true leftover set after both fixes.** This is now stated in "Platform notes" in `docs/devops/eval-suite.md` and in the comment above `runReplay`:
- the run's compile cache;
- **at most one empty `vetscribe-eval-*` directory**, belonging to a spare that the CLI was forking when it was killed. `spawnWorker` creates a worker's directory, then forks it, synchronously and one worker at a time (by round 22's V1 design). A kill between the two leaves a directory that no process owns.

The e2e test now asserts exactly that set:
- exactly one compile cache;
- at most one case directory, and any one left must be empty;
- nothing else.

It waits up to 20 s for the worker group to exit, then checks that the doc and the comment name every part of the set. The operator steps, which say to remove `%TEMP%\vetscribe-eval-*` and `%TEMP%\vetscribe-eval-cache-*`, already cover both.

**Counts on the combined code.** This is `10bc866`'s tree, run uncommitted just before the commit ([evidence/v8-green.log](evidence/v8-green.log)). It was on macOS with 8 busy loops from `specs/265-eval-replay-load/evidence/load-profile.mjs`, at load averages of 10 to 23.

| Command | Runs | Tests | Pass | Fail |
| --- | ---: | ---: | ---: | ---: |
| `node --test test/eval-windows-limitation.test.js` | 20 | 80 | 80 | 0 |
| `node --test $(cat related.txt)` (`eval-interrupt-cleanup`, `eval-worker-pool`, `eval-replay-timing`) | 1 | 21 | 21 | 0 |

**Linux, on the combined code** ([evidence/v8-linux.log](evidence/v8-linux.log), scripts in `evidence/probes/v8/`). This was the same 2-CPU container with 8 busy loops, running the mimic script for 10 runs with a 60 s wait for the worker group. In all 10 runs the group exited, and nothing was left but the compile cache. On `2e9fe16`, 16 of 20 runs had left four empty spare directories.

**Note.** On a 2-CPU host with 8 busy loops, spares can take more than 20 s to load: in the baseline, the worker group was still alive at 20 s in 15 of 20 runs. The e2e test's 20 s wait for the group (`until`) could then fail on its "every worker exits by itself" assertion, before any directory check. That didn't happen in CI, where the group exited, and the wait is bounded on purpose.

## AC coverage

| Item | AC | Unit | Integration | E2E | Met |
| --- | --- | --- | --- | --- | --- |
| #294 | AC1: `parseCollection` and `parseChanges` keep at most the position | `unit AC1` ×3 and `unit AC1/AC2` ×2 (no cause; `{ file, offset, line, column }`; quoted position text ignored; `{ file, line }`) | `integration AC1` (positioned `visits.json`), `integration AC1/AC2` (each source, change logs at line 2) | `e2e AC1/AC2` (closed `SOURCE_INVALID`, exit 2) | Yes |
| #294 | AC2: `util.inspect` holds no fixture value | `unit AC1/AC2` (full-depth inspect with `showHidden`, `JSON.stringify` and the stack, for both parsers, truncated input and the validator) | `integration AC2` (marker and in-process command, including `%o`) | `e2e AC2` (Node's uncaught print) | Yes |
| #293 | AC1: report older than a set age as a count and no paths, or remove when no import holds the lock | `unit AC1` ×5 (age 1 h, filter, sweep only when asked, missing dir, closed report) | the five SQLite tests and the PostgreSQL test (old vs young, dry run, held lock refuses, waiter proceeds, SIGKILL orphan) | `e2e AC1` (text and `--json` counts; no path, name, stamp or value) | Yes |
| #293 | AC2: an integration test with an orphan staging directory | | every integration test plants real orphans; the SIGKILL test uses a real killed import's orphan | | Yes |
| #292 | AC3: the Windows limitation is documented beside `runReplay` | `unit (AC3)` (the kill target per platform, and the comment above `runReplay`) | `integration (AC3)` (win32 emulation: the CLI is killed, the forked worker survives) | `end-to-end (AC3)` (a CLI-only hard kill of the real replay leaves the documented leftovers; the doc says what to do) | Yes (emulated) |

AC1 and AC2 of #292 were delivered in round 22 (PR #303), and their tests (`test/eval-interrupt-cleanup.test.js`) passed in every full run here.

## Findings

No blocker or important findings, so nothing was fixed on this branch.

| ID | Severity | Bug | Evidence | Fixed here or to file | Proposed issue title and ACs |
| --- | --- | --- | --- | --- | --- |
| V1 | Nit | #293 | When the first import holds its SQLite write transaction longer than the 5 s busy timeout, an overlapping run's `acquireLock` write fails with `failed (STORAGE_BUSY)`, exit 1, after 5.5 s. The new docs promise a wait and then `IMPORT_IN_PROGRESS`, exit 2. The result is still clean and the rerun is safe. The same queue lets the holder's lease renewal lapse during a long transaction, or let a waiter in early after a long read (the brief's low finding). A 100,000-record import commits in 0.29 s, so this needs millions of records | To file (low) | **Legacy import lock wait reports STORAGE_BUSY instead of IMPORT_IN_PROGRESS during a long SQLite write.** AC1: `acquireImportLock` treats a `STORAGE_BUSY` from `acquireLock` as "not yet acquired" and keeps waiting until the deadline, then refuses with `IMPORT_IN_PROGRESS` (exit 2). AC2: an integration test holds the first import's write transaction past the busy timeout (`beforeCommit`), and the second run gets `IMPORT_IN_PROGRESS` or `already_imported`, never `failed`. AC3: the SQLite lease renewal can't lapse while its own holder runs a write (for example, renew outside the shared queue, or a TTL longer than the busy timeout), with a unit test |
| V2 | Nit | #293 | A `backups/` directory without read permission (mode 0300) now makes both the import and the dry run fail with `failed (EACCES)`, exit 1. `main` imported and reported `would_import`. Reachable only by changing host permissions | To file | **Legacy import fails when the backup directory can't be listed for the stale-staging sweep.** AC1: if `sweepStaleStaging` can't list or `lstat` entries, the run reports a closed line (for example `could not check for stale staging directories`), with no path, and goes on with the dry run or import as before. AC2: integration tests with `backups/` at mode 0300, for a dry run and for an import |
| V3 | Note | #293 | Direct `store.importLegacyJson` callers don't take the lock. The only callers are the migrate command and `lib/eval/seed.js` (a fresh per-case temporary directory). The 1 h age guards the rest | No issue. Mention it when closing #293 | — |
| V4 | Low (pre-existing) | #294 | `lib/storage/errors.js` (`storageUnavailable`, `storageBusy`, `storageWriteFailed` and others) keeps raw driver errors as `cause`. These can hold paths or connection details, never legacy source text. The CLI prints only closed codes | To file (low), or fold into an existing logging-hygiene issue | **Storage errors keep raw driver errors as their cause.** AC1: `StorageError`s from the SQLite and PostgreSQL adapters keep at most the driver's closed code (`SQLITE_BUSY`, SQLSTATE), not the driver error object. AC2: a unit test checks that `util.inspect(err, { depth: Infinity })` of a connection failure and of a busy error holds no path, host, user or password |
| V5 | Nit (pre-existing) | #294 area | A non-UTF-8 byte inside a string value in `patients.json` or `visits.json` is decoded to U+FFFD and imported silently. The retained copy keeps the original bytes, so nothing is lost. Files the legacy app wrote are UTF-8, so only a hand-edited or re-encoded file can reach this | To file | **Legacy import silently replaces invalid UTF-8 in source values.** AC1: `readLegacyStorage` decodes each source with a fatal UTF-8 decoder and refuses invalid bytes as `SOURCE_INVALID`, keeping at most the file and byte offset. AC2: unit and e2e tests with a Latin-1 byte inside a name: refused, exit 2, no value in the output |
| V6 | Nit | #292 | On `win32`, the `ReplayError` message still says "its process group was killed". Nothing sweeps a hard-killed Windows run's `%TEMP%\vetscribe-eval-*` and `vetscribe-eval-cache-*` directories. Both are documented, with the operator steps | To file (low; Windows isn't a supported CI platform) | **Eval replay on Windows: accurate kill message and a sweep of stale eval temp directories.** AC1: on `win32`, `ReplayError` says the CLI process was killed, not its process group. AC2: the eval CLI removes `vetscribe-eval-*` and `vetscribe-eval-cache-*` directories directly in `os.tmpdir()` that are older than a set age and belong to no live worker, with a unit test on the age and ownership filter |
| V7 | Note (test infrastructure) | none | Under host load averages of 30 to 59, these failed and then passed on the same SHA: HA-02 e2e, HA-03 e2e (#242), HA-03 integration `fenced` in round 1, HA-04 e2e (#301) and integration, #251's pre-warmed e2e (170 s timeout), `265 integration: an aborted test kills the replay`, the PostgreSQL contract timeouts, the `mcp-approval` TTL, the `production-mode` e2e and the `#209` e2e server start. HA-03 integration failed in 3 of 5 full PostgreSQL runs, including run 5e at load 10 to 14, and is the only one not already covered by a filed issue | File HA-03 integration. The others are filed, or seen only at load 45 or more | **Flaky test: HA-03 integration sees `fenced` instead of `ran` for one owner per slot under load.** AC1: find the timing window behind `round 1: one owner` (`test/ha03-scheduled-work-integration.test.js:58`) and replace it with an observable state or the database clock. AC2: 20 consecutive full-file runs under 8 busy loops with 0 failures, with the command and load recorded |
| V8 | Important (test red in CI) | #292 | PR #315 CI: after a CLI-only hard kill, two case directories were left, but the doc and the test allowed one. Cause 1 (found here): a spare that is SIGKILLed during its last synchronous module load dies on an uncaught EPIPE from its `ready` send, without removing its directory. Cause 2: a finished case's directory awaits the CLI's async removal (the owner's `dc62b8a`) | **Fixed here:** `dc62b8a`, then `6d034af` (red) and `10bc866` (fix, doc and comment). See "PR #315 CI follow-up (V8)" | — |
