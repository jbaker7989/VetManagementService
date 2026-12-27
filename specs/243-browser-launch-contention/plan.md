# Plan: #243

## Technical context
Node v24.20.0 `node:test`, Google Chrome 159 (`QA_CHROME`), Node's built-in `WebSocket` for the DevTools protocol. No new dependencies.

## Design
- `test/browser/chrome.js` (helper, not matched by the `*.browser.test.js` glob):
  - `chromeLaunchArgs(profileDir)`: headless flags (the union the files used before, plus background-throttling off so parallel pages are not deprioritised) and `--remote-debugging-port=0`.
  - `launchChrome({ executable })`: spawns Chrome detached (own process group) with a fresh temporary profile, reads `DevToolsActivePort`'s `DevTools listening on ws://…` line from stderr within a bounded start limit, appends to `VET_CHROME_LAUNCH_LOG`, and returns `{ wsEndpoint, pid, close() }`. `close()` sends `Browser.close`, kills the group after 5 s if needed, and removes the profile.
  - `dumpDom(url, { budget, timeout })`: connects to the shared endpoint (`VET_CHROME_WS` from the global setup, else a lazily started process-local Chrome killed on process exit), creates a browser context and page, runs the Q2 sequence, returns the DOM, and disposes the context. On the real-time limit or a Chrome error it disposes the context and throws once with URL, budget and limit.
  - `createCdpSession(socket)`: minimal request/response/event client used by `dumpDom`, testable against a scripted peer.
- `test/browser/global-setup.js`: `globalSetup` launches one Chrome when `QA_CHROME` is set and exports `VET_CHROME_WS` to the test processes; `globalTeardown` closes it.
- `package.json`: `test:browser` adds `--test-global-setup=test/browser/global-setup.js`.
- All 20 browser test files call `dumpDom` instead of `execFile(QA_CHROME, …)`, keeping their own budgets and limits and dropping their temporary profiles.

## Tests (written first)
- Unit `test/browser-launcher-unit.test.js` (runs in `npm test`, no Chrome).
- Integration `test/browser/chrome-launcher.browser.test.js` (real Chrome, simultaneous demand from 9 processes).
- E2E `test/browser/runner-e2e.browser.test.js` (the real runner command over real browser test files) plus `evidence/runs.sh` for 20 full runs.

## Constitution check
Spec Kit artifacts in this folder; tests red before implementation; three test levels; synthetic data only; no production code changes.
