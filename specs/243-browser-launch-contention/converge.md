# Converge: #243 Stabilize the browser suite's headless Chrome launches

**Base:** `main` 82cb302. **Branch:** `r17-243`. **Commits:** 2dd908d, 905fc9c, 09e2ec7, 10e542f (+ this evidence commit).
**Change:** test infrastructure only (`test/browser/`, `test/helpers/browserRunner.js`, `package.json` `test:browser`, README testing note). `lib/`, `public/`, `server.js` untouched.
**Machine:** Mac17,2 Apple M5, 10 CPUs, 16 GiB, macOS 27.2.1 (26B131) arm64; Node v24.20.0; Google Chrome 159.0.8154.113. Host shared with other round-17 workers: load average 80–260 during the evidence runs.

## Status: AC4 gate NOT met on the final commit
Four 20-run attempts were made, each run with `QA_CHROME=… bash specs/243-browser-launch-contention/evidence/runs.sh 20`, which stops at the first failure:

| Attempt | Commit | Result | First failure |
| --- | --- | --- | --- |
| 1 | 2dd908d | 18 pass, fails run 19 | `rx-missing-patient` page held by an in-flight `fonts.googleapis.com` request (found later): fixed in 905fc9c |
| 2 | 905fc9c | **20/20, 0 failures** (`runs-attempt2.log`) | none, but 5 runs had a 20–27 s post-test runner hold: fixed in 09e2ec7 |
| 3 | 09e2ec7 | 12 pass, fails run 13 | `conversation-viewer`: page stopped "while running virtual time", nothing in flight, load 125–170. Not reproduced in 675 stress tests; diagnostics added in 10e542f |
| 4 | 10e542f | 17 pass, fails run 18 | `network.browser.test.js:325` late upload preview: budget spent in 210 ms before the harness passed. Not reproduced in 90 isolated runs |

So 20 consecutive zero-failure runs were met once (attempt 2) on an intermediate commit, not on the final one. The remaining failures are rare (about 1 in 15–20 full runs at load average 125–240), single-test, and distinct from the launch contention in the issue. They are virtual-time stalls inside individual pages, and both affected tests passed hundreds of isolated repeats. They are reported, not masked: there are no retries, and no timeout was raised.

## Root causes found and fixed (each red first, `evidence/red.log`)
1. **Per-test Chrome launches** (issue cause). 60 cold starts and shutdowns per run, 9 files at once. Chrome's teardown watchdog exited 2 after printing a complete DOM, launches hit their real-time limit, and killed Chromes were orphaned. Baseline on main: 3/3 full runs failed (4–9 failures each), and a serial run failed 10/63 (`evidence/baseline.log`). **Fix:** one Chrome per `test:browser` run (global setup), and a fresh browser context per page over DevTools with the same virtual-time budget and real-time limit.
2. **Internet dependency.** `public/index.html` loads Google Fonts. Virtual time does not advance while a fetch is pending, so a slow internet request held pages past their limit; this is likely also the issue's original `rx-outage` 22 s timeout. **Fix:** `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` (hermetic).
3. **Node's built-in WebSocket** failed about 1 in 300 DevTools handshakes under load without giving a cause. **Fix:** a small http-upgrade WebSocket client: 1800/1800 pages under the same load.
4. **Runner held open** 18–25 s (and, we believe, the 300 s hangs seen) by `chrome_crashpad_handler`/`GoogleUpdater`, which inherit Chrome's stderr pipe outside its process group. **Fix:** no stdio pipes; read `DevToolsActivePort`; kill the temporary Chrome's group at teardown (5 s → 20 ms).
5. **Orphans on interrupt.** **Fix:** `--remote-debugging-pipe` ties Chrome's life to its owner. SIGINT, SIGTERM and SIGKILL of the runner at 3–6 s leave 0 Chrome processes.
6. **Unbounded cleanup waits.** **Fix:** bounded (`atMost`).
A page timeout now names its URL, budget, limit, the step it stopped at, the requests still in flight, and the page's own state.

## AC-to-test matrix
| AC | Test (level) | Result |
| --- | --- | --- |
| AC2 | `test/browser-launcher-unit.test.js`: `243 unit (AC2): test:browser runs the shared-Chrome global setup at default runner concurrency` (unit) | pass |
| AC2 | `243 unit (AC2): no browser test file starts Chrome itself; every page goes through dumpDom` (unit) | pass |
| AC2/AC3 | `243 unit (AC2/AC3): launch flags are headless, use an ephemeral DevTools port and the given profile, and never dump-dom` (unit) | pass |
| AC2 | `243 unit (AC2): a page follows Chrome's dump sequence and its context is disposed` (unit) | pass |
| AC3 | `243 unit (AC3): a page that never spends its budget fails once at its limit with URL, budget and limit, without a retry` (unit) | pass |
| AC3 | `243 unit (AC3): a Chrome error during a page is reported once and the context is still disposed` (unit) | pass |
| AC3 | `243 unit (AC3): a Chrome that never answers the page close cannot hold the test past its limit` (unit) | pass |
| AC2 | `243 unit (AC2): the DevTools WebSocket codec masks client frames and reassembles split, long and fragmented server frames` (unit) | pass |
| AC1/AC2/AC3 | `test/browser/chrome-launcher.browser.test.js`: `243 integration (AC1/AC2/AC3): simultaneous test files share one Chrome, every page completes and no Chrome is left running` (integration, real Chrome, 9 files × 3 pages) | red on legacy (27 launches, 2/27 failed); green (1 launch, 27/27, ~3 s) |
| AC3 | `243 integration (AC3): a Chrome helper that outlives Chrome cannot keep the run alive` (integration) | red 30.5 s; green 0.75 s |
| AC2/AC3 | `test/browser/runner-e2e.browser.test.js`: `243 e2e (AC2/AC3): the test:browser runner passes real browser files with one Chrome and leaves nothing running` (e2e, real runner, 6 real files incl. rx-outage) | red on legacy (23 launches, 6/22 failed); green (1 launch, 22/22) |
| AC4 | `evidence/runs.sh` × 20 | see Status: met in attempt 2 only |

## Other verification
- `npm test` (no PostgreSQL) on 10e542f at load average about 180: 1727 tests, 1681 pass, 2 fail, 1 cancelled, 43 skipped. The 8 `243 unit` tests pass. Failures: `test/eval-replay.test.js` "29 end-to-end" times out at 180 s, and fails the same way on unchanged main 82cb302 at this load (2 failures there). `cycle2-lease` C2L and `cycle3-claude-review` C3R #18 pass when re-run alone (6/6, 9/9). None of these files, nor `lib/`, `scripts/` or `server.js`, is changed here.
- `git diff --check`: clean.

## Findings to file (not fixed here)
- F1: rare virtual-time stall in `conversation-viewer` (attempt 3 run 13); diagnostics now in the error.
- F2: rare early budget expiry in `network.browser.test.js` "late upload preview" (attempt 4 run 18); suspected blob/File read outside `pauseIfNetworkFetchesPending`.
- F3: under 9 parallel copies at load average 225+, a `conversation-viewer` "broken chain" fixture never resolved before Chrome was reached (idle process, servers listening, 5+ min); test-fixture side.
- F4: `test/eval-replay.test.js` e2e exceeds its 180 s limit at high host load (pre-existing on main).
