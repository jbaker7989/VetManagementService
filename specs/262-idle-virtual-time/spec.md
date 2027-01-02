# #262 Browser virtual time can stall an idle conversation viewer page

**Issue:** [#262](https://github.com/jbaker7989/VetManagementService/issues/262) (P1 bug). **Base:** `origin/main` `afb9b0f`. **Branch:** `jbaker7989/next-priority-262`.
**Scope:** test infrastructure only: `test/helpers/chromePage.js` (new), `test/browser/conversation-viewer.browser.test.js` (fixture Chrome call and relay), and new tests. `lib/`, `public/` and `server.js` are untouched.

## Problem
In #243 attempt 3 (run 13, load average 125–170), the `conversation-viewer` admin page reached its 30 s real-time limit while Chrome was running virtual time with no request in flight. The page normally finishes in about 0.5 s. The harness of every browser test records its result on the page (`data-conversation-qa`) within about one second of virtual time. The DOM was still read only when Chrome had spent the whole 15 s virtual-time budget. Until then virtual time kept running the app's own timers: the review-queue poll every 1.5 s and the provider status poll every 15 s. Each poll pauses virtual time for a real HTTP round trip through the relay and the app. A finished page therefore still depended on host load for up to 15 s of virtual time, and under enough load that used up the real-time limit.

The main branch's harness is a per-test `chrome --headless --virtual-time-budget=15000 --dump-dom` with a 30 s `execFile` timeout. The shared-Chrome runner is on the unmerged #243 branch (`r17-243`). This story adds a minimal reusable runner on main that #243 can adopt.

## Acceptance criteria (from the issue)
- **AC1** Reproduce or isolate the page-level virtual-time stall with a deterministic test.
- **AC2** Browser tests that are idle or have completed their network work cannot consume the entire virtual-time budget without progress.
- **AC3** Preserve the current no-retry behaviour and the existing timeout bounds.
- **AC4** Unit, integration and end-to-end regression coverage.
- **AC5** Pass the browser suite's 20 consecutive run gate on the final commit. *Codex runs this gate after integration.*

## Requirements
- R1 The page runner loads a page the way `--virtual-time-budget --dump-dom` does: the budget starts when the main frame starts loading (`pauseIfNetworkFetchesPending`), and the same 15 s budget and 30 s limit apply.
- R2 With a `done` CSS selector, the runner reads the DOM as soon as the selector matches (finishedBy `done`), or at budget expiry if that comes first. Without it, only the budget ends the page.
- R3 Requests that are still pending keep holding virtual time. A page is done only when its own harness says so.
- R4 A missed limit fails once with no retry. The failure names the URL, budget, limit and step, says whether the page was idle or waiting on named requests (method and path only), and includes the page's own state. It is reported within `PROBE_MS` (1 s) of the limit. The limit is claimed synchronously, so a result that arrives during the probe is not reported as success.
- R5 If Chrome exits (the pipe closes), the page fails at once. A caller `AbortSignal` also fails it at once. Cleanup is bounded separately from the page (1 s to ask Chrome to close, then the process group is killed, with a 5 s wait for exit). The profile is always removed and the group is always killed, even after a crash.
