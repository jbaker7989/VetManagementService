# Converge: #262 idle browser virtual-time stall

**Base:** `origin/main` `afb9b0f`. **Branch:** `jbaker7989/next-priority-262`. **Final code commit:** `4827c1a`.
**Machine:** the shared host (see `sysctl hw.model` in `evidence/green.log`), Node v24.20.0, Google Chrome 159.0.8154.113. Load average 16–97 during the evidence runs.
**Change:** test infrastructure only: `test/helpers/chromePage.js` (new), `test/browser/conversation-viewer.browser.test.js` (fixture Chrome call and relay), and new tests. `lib/`, `public/` and `server.js` are untouched.

## Root cause (AC1)
The main harness read a browser test page only when Chrome had spent its whole virtual-time budget (`--virtual-time-budget=15000 --dump-dom`). A harness finishes and writes its result (`data-conversation-qa`) within about 1 s of virtual time. After that, the page still ran virtual time through the app's own timers for the rest of the budget: the review-queue poll every 1.5 s (`public/app.js:1250`) and the provider status every 15 s (`public/agents.js:51`). Each poll pauses virtual time for a real HTTP round trip through the relay and the app. Time after the page was done therefore still depended on host load, which is how the 30 s limit was reached "while running virtual time" with nothing in flight at the moment of sampling (#243 attempt 3, run 13).

**Deterministic isolation:** `262 integration (AC1/AC2)` in real Chrome with a server whose delays the test controls. On the budget-only runner, the page already had `data-qa="passed"` at 3.4–6.2 s of virtual time and still hit its limit: "stopped while running virtual time; requests still in flight: GET /poll" (`evidence/red.log`, `evidence/red-integration-rev.log`). The unit tests force the same condition over a fake DevTools protocol.

## Fix
`pageDump/loadPage({ budget, timeout, done, signal, onLaunch })`:
- **`done`:** the DOM is read when a CSS selector matches. A MutationObserver is installed before any page script and calls a DevTools binding. The page finishes at done or at budget expiry, whichever comes first. Without `done`, only the budget ends the page, as before.
- **Limits:** budget, limit and no-retry are unchanged. The outcome is claimed once, synchronously: result, limit, Chrome exit or abort. A limit failure says **idle** (no request in flight, done not reached) or **waiting** on named requests (method and path only), plus the page's state. It is reported at most `PROBE_MS` (1 s) after the limit.
- **Exit and abort:** Chrome exiting fails the page at once, and so does a caller `AbortSignal`, for #264 phase deadlines.
- **Cleanup:** cleanup has its own bounds: `CLOSE_ASK_MS` of 1 s, then the process group is killed even after a crash, then `CLOSE_GRACE_MS` of 5 s for exit, then the profile is removed.
- **Transport and network:** DevTools runs over `--remote-debugging-pipe` with no stdio pipes. Network is hermetic (only 127.0.0.1 resolves).

conversation-viewer uses `loadPage(url, { budget: 15000, timeout: 30000, done: '[data-conversation-qa]' })`. Its relay logs and can delay background polls, and answers a poll left behind after teardown with 502. For #264, get the fixture diff with `git diff afb9b0f 4827c1a -- test/browser/conversation-viewer.browser.test.js` (commits `ebc715c` and `f8bf572`).

## AC-to-test matrix
| AC | Test (level) | Red (unchanged budget-only runner) | Green |
| --- | --- | --- | --- |
| AC1/AC2 | `test/chrome-page-progress-unit.test.js` "a page that reaches its done state is read at once..." (unit) | limit at 1500 ms | pass |
| AC2 | unit "a genuinely pending request still holds the page..." | limit | pass |
| AC3 | unit: stalled page fails once at its limit, no retry; idle versus waiting report; Chrome exit; abort; bounded probe; budget path with and without done | 4 of 7 red (new behaviour); 3 regression tests pass | pass |
| AC3 | unit "a DOM read that completes after the limit, while the page is probed, is still the limit failure" (Codex probe) | red on `805a6a1`: "Missing expected rejection" (`evidence/red-deadline.log`) | pass |
| AC1/AC2 | `test/browser/chrome-page-progress.browser.test.js` "real Chrome reads a done page at once while it keeps polling a slow server, after its pending request" (integration) | limit at 20 s with the page passed | pass, 1–6 s |
| AC3 | integration: idle page without done read at budget; limit with a request in flight; abort and crash leave no Chrome or profile | the budget test passes; the others red | pass |
| AC1/AC2 | `test/browser/conversation-viewer.browser.test.js` "262 e2e: a finished admin conversation page is read at once while the app keeps polling a slow API" (e2e, normal fixture entry) | read at 15059 ms of virtual time | pass, about 1 s virtual |
| AC4 | all of the above | | |
| AC5 | 20 consecutive full `npm run test:browser` runs | | **Codex, on the final integrated candidate** |

## Verification
- Green on the new and affected files: `evidence/green.log`, 9+4+5 on `f8bf572`. Then on `4827c1a`: `evidence/stress.log` has **15/15 consecutive runs of the 3 files (19 tests each), 0 failures**, no retries, 26–33 s per run, load 33–97.
- `npm test` on `4827c1a`: 2430 tests, 2300 pass, **0 fail**, 130 skipped (PostgreSQL and other environment-gated suites) (`evidence/npm-test.log`).
- Full `npm run test:browser`:
  - Run 1 on `8fe418c` (`evidence/browser-suite-run1.log`): 76 tests, 74 pass, 2 fail. One failure was the new abort/crash test, which used a 1.5 s timer. Fixed in `4827c1a` with readiness signals and re-verified red on the seam. The other was `network.browser.test.js` "generic denials", a legacy `--dump-dom` "Command failed".
  - Run 2 on `4827c1a` (`evidence/browser-suite-run2.log`): 76 tests, 71 pass, 5 fail. All 5 are legacy per-test `--dump-dom` Chrome "Command failed" launches in files this story does not touch (the #243 launch-contention class). All new-runner pages passed. 0 runner Chrome processes were left.

## Findings
- **N1 (pre-existing, #243):** legacy per-test `--dump-dom` launches still fail under suite load: 1 in run 1 and 5 in run 2 at load 40–90. The full suite cannot meet AC5 until the other browser files move to a non-`--dump-dom` runner (#243's shared Chrome or this `loadPage`). Moving them is outside #262's fixture scope.
- **N2 (observation):** twice, `pgrep -f vet-chrome-page` counted 11 transient processes right after a run. They were gone at the next check and did not reproduce in 6 dedicated iterations. Other lanes on this host may use the same runner and `$TMPDIR` profile prefix. The crash and abort integration test asserts that no process or profile is left for its own Chromes.
- **N3:** whether the #243 attempt-3 page had reached its done state is unknown, because that run predates the page-state diagnostics. If it had not, the runner now fails within its bounds and names idle versus waiting.
