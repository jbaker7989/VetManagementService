# Converge: #263 upload-preview diagnostics (observability story)

**Issue:** [#263](https://github.com/jbaker7989/vet-agent-build/issues/263). **Branch:** `r17-243` (diagnostics 306a27d, whitespace fix 1b36e26, and the AC8 session-acquisition follow-up on top of them; not pushed).
**Machine:** Mac17,2 Apple M5, 10 CPUs; Node v24.20.0; Google Chrome 159.0.8154.113. Shared host: load average 155–212 during the evidence runs.

## Status: instrumentation complete; the cause is NOT established
The diagnostics work and are tested at all three levels. In 70 runs of the late-upload fixture under load (35 before AC8 and 35 after; each set is 30 runs alone plus 5 full `test:browser` runs), the flake from #243 attempt 4 did not reproduce, so no failing run has been captured with the new events. **#263 stays open.** The events narrow what a failure could be (see Findings), but they do not show where virtual time ran in the observed failure.

## What was added
- `tslog` 5.5.1 (exact pin, `dependencies`). The app has no bundler and its CSP is `script-src 'self'`, so `server.js` serves the package's browser ESM build at `/vendor/tslog/` (relative imports only, crawled in the integration test). `public/diagnostics.js` loads it with a dynamic `import("/vendor/tslog/index.browser.js")` only when `localStorage.vetDiagnostics === "upload"`. No bare specifier reaches the browser.
- Off by default: tslog is never requested and every trace call does nothing. When on, events stay in page memory (`window.__vetDiagnostics`) and are never sent anywhere. Start-up never waits for tslog: events marked before it loads are queued, then logged in order.
- Page events (`public/app.js`): `file.read.*` (#handleFile), `session.acquire.*` (#ensureSession, traced from the upload caller `readStream` around its `await ensureSession()`; AC8), `upload.request.*` / `upload.response` / `upload.stream.*` (#readStream), `preview.render.*` (#showPreview). Each carries `seq, flow, run, phase, span, status, source, atMs, sinceStartMs, sincePrevMs`, plus `durationMs` on terminal events. Unfinished spans are reported as `<span>.pending` with `startedAtMs` and `elapsedMs`. Failures carry `errorName`, `errorCode`, a sanitized `errorStack` and the `callsite` (`function@file:line:col`).
- Harness report (`test/browser/chrome.js#pageDump`, via `dumpDom`'s `onDiagnostics`): budget, real elapsed ms, page virtual clock, in-flight `METHOD /path` (no query), page events, page pending markers, and the harness's own phases (`page.open`, `page.load`, `virtual-time.run`, `dom.read`). Each harness phase is `success`, `pending` (stopped by the limit) or `fail` (with a sanitized error). The late-upload test prints its report with `t.diagnostic` and in its assertion message.
- Privacy: an allow-list of numbers, booleans and fixed names only. File contents, file names, patient and owner values, session IDs, payloads, error messages, origins, queries and host paths are never kept. Tests use synthetic secrets to check this.

## Phase table: logging locations and status (real Chrome, `green-ac7.log`, `green-ac8.log`)
| Location (source) | Phase | Happy path (AC1 e2e) | Error / stall path | Duration (virtual ms) |
| --- | --- | --- | --- | --- |
| public/app.js#handleFile | file.read.start → finish / error | start → success | AC6: `file.read.error` fail, `NotReadableError`, callsite `handleFile@app.js:429:5` | 0 in every run |
| public/app.js#ensureSession (AC8) | session.acquire.start → finish / error, before upload.request.start | start (`joined:false`) → success (`changed:false`) | Start-up request never answers → upload joins it (`joined:true`) → `session.acquire.pending`, elapsed > 4000 ms, nothing in flight, no `upload.request.start`. Upload-started renewal refused (503) → `session.acquire.error` fail `Error`, callsite `readStream@app.js:191:12`, stack `["(anonymous)@app.js:95:24","readStream@app.js:189:22","streamRequest@app.js:175:5","handleFile@app.js:451:3"]`. Upload-started renewal hangs → pending (`joined:false`) | 0 in every late-upload run |
| public/app.js#readStream | upload.request.start → upload.response / upload.request.error | start → success (`httpStatus` 200) | AC6: refused → `upload.response` fail (500, `ok:false`), callsite `readStream@app.js:199:10`. AC7: mocked response never arrives → `upload.request.pending`, elapsed 4932 ms, nothing in flight | late-upload fixture 1490–1500.1 |
| public/app.js#readStream | upload.stream.start → event × n → finish / error | start → 4 events → success | AC6: broken stream → `upload.stream.error` fail `TypeError`, callsite `readStream@app.js:218:14`, stack `["(anonymous)@(page):163:41"]` | 0 (broken stream 50.1) |
| public/app.js#showPreview | preview.render.start → finish / error | start → success (rows 1) | not run in the late-upload fixture, because its preview belongs to an expired session and is rejected before rendering | 0 |
| test/browser/chrome.js#pageDump | page.open, page.load, virtual-time.run, dom.read | all success | unit: limit → `virtual-time.run` pending. Chrome error → `dom.read` fail, callsite `pageDump@browser/chrome.js:…` | real ms: open ~200, load ~9, virtual-time.run 31–318 |

## T8 repeat runs (`evidence/runs.log`, `evidence/runs.sh 30 5`)
| Kind | Runs | Late-upload result | Suite failures | virtual-time.run real ms | file.read ms | session.acquire ms | request ms | stream ms | pending | in flight |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| focused, AC7 code (`runs-ac7.log`) | 30 | 30 ok | 0 | 31–318 | 0 | (not traced) | 1490–1500.1 | 0 | none | none |
| full `test:browser`, AC7 code (70 tests) | 5 | 5 ok | 0 | 33–211 | 0 | (not traced) | 1499.9–1500 | 0 | none | none |
| focused, AC8 code (`runs.log`) | 30 | 30 ok | 0 | 35–271 | 0 | 0 (own request, `joined:false`) | 1470–1500.1 | 0 | none | none |
| full `test:browser`, AC8 code (72 tests) | 5 | 5 ok | 0 | 33–213 | 0 | 0 | 1499.9–1500.1 | 0 | none | none |

Load average was 155–228 across both sets.

## Findings (they narrow the failing phase; none of them is the cause)
1. `File.text()` costs 0 virtual ms in all 35 runs, and it finishes before the request starts. In passing runs it is not where virtual time runs.
2. Virtual time in this fixture is spent inside the `upload.request` span: about 1500 ms while the mocked `fetch`, a JS promise, waits for the session renewal. Nothing is on the network then, so `pauseIfNetworkFetchesPending` never pauses it. The AC7 e2e shows that a mocked response that never arrives lets the whole budget run out inside that span, with an empty in-flight list.
3. In passing runs the budget is spent in 31–318 ms of real time. The 210 ms in the #243 attempt-4 failure is therefore normal, not a sign of anything unusual.
4. (AC8) The upload's own session acquisition takes 0 virtual ms in all 35 AC8 runs and completes before `upload.request.start`. A stuck or refused `/api/session` is no longer invisible: it appears as `session.acquire.pending` or `fail` with no `upload.request.start` after it. In passing runs, then, the session wait in `readStream` is not where virtual time runs. The fixture's 1500 ms is spent after `upload.request.start`, while its mocked upload waits for the session to be replaced through the review queue's renewal.
5. A future failing run will print the report. If `session.acquire.pending` or `fail` is listed, the upload's session wait was the gap. If `upload.request.pending` is listed, the session renewal or the release of the mocked response did not happen within the budget. If `file.read.pending` is listed, the file read was the gap. If the preview phase is listed, rendering was. If nothing is pending, the harness's own completion check is next to examine.

## AC-to-test matrix
| AC | Test (level) | Result |
| --- | --- | --- |
| AC4 | `263 unit (AC4): diagnostics are off unless vetDiagnostics is "upload", and off never loads tslog` (unit) | pass |
| AC1 | `263 unit (AC1): phase events go through tslog in order with seq, atMs, sinceStartMs and sincePrevMs` (unit) | pass |
| AC3 | `263 unit (AC3): sanitizeFields keeps only allow-listed numeric, boolean and enumerated values` (unit) | pass |
| AC3 | `263 unit (AC3): stored events carry no tslog metadata, file contents, names, session IDs or payloads` (unit) | pass |
| AC4/AC6 | `263 unit (AC4/AC6): start-up never waits for tslog, and a tslog that fails to load keeps the phases without throwing` (unit) | pass |
| AC7 | `263 unit (AC7): every phase carries span, status and source, terminals carry durationMs, and unfinished spans are reported pending` (unit) | pass |
| AC7/AC3 | `263 unit (AC7/AC3): error records carry a safe name, code, sanitized stack and the logging callsite, and nothing else` (unit) | pass |
| AC2/AC3 | `263 unit (AC2/AC3): budget expiry reports budget, real elapsed, page clock, in-flight paths without queries and page events` (unit, scripted DevTools) | pass |
| AC2 | `263 unit (AC2): a page that hits its limit still reports its diagnostics once` (unit) | pass |
| AC7 | `263 unit (AC7): the harness report lists its phases with status, duration and source, pending at the limit and failed on a Chrome error` (unit) | pass |
| AC5 | `263 integration (AC5): the app serves the tslog browser build and every module it imports, as JavaScript under its CSP` (integration, real `createApp` over HTTP) | pass |
| AC4/AC5 | `263 integration (AC4/AC5): diagnostics.js is served and index.html does not load tslog by default` (integration) | pass |
| AC1/AC3/AC4/AC7 | `263 e2e (AC1/AC3/AC4): an opted-in upload logs every phase in order with timing and no sensitive values` (e2e, real Chrome) | pass |
| AC6/AC7 | `263 e2e (AC6): a failed file read logs file.read.error with its name only, and a broken or refused response logs its error` (e2e) | pass |
| AC7 | `263 e2e (AC7): an upload response that never arrives is reported pending at readStream when the budget runs out` (e2e) | pass |
| AC8 | `263 unit (AC8): session acquisition is its own span at public/app.js#ensureSession, pending while it waits and fail with safe error fields` (unit) | pass |
| AC8 | `263 integration (AC8): the served app traces session acquisition from the upload caller, before the upload request and around the shared request` (integration, real `createApp` over HTTP) | pass |
| AC8 | `263 e2e (AC8): a session renewal that started at page start-up and never answers is reported pending before the upload request` (e2e, real Chrome) | pass |
| AC8 | `263 e2e (AC8): a session renewal started by the upload that fails or hangs is reported fail or pending before the upload request` (e2e) | pass |
| AC4 | `263 e2e (AC4): without opt-in the upload works, tslog is never requested and the page records no diagnostics` (e2e) | pass |
| AC2 | `a late upload preview cannot restore an expired session or expose confirmation` (existing e2e, now opted in and reporting) | pass (70/70) |

Red evidence: `evidence/red.log` (AC1–AC6, before any implementation) `evidence/red-ac7.log` (AC7 tests before the AC7 implementation) and `evidence/red-ac8.log` (AC8 tests before the AC8 implementation). Green evidence: `evidence/green.log`, `evidence/green-ac7.log` and `evidence/green-ac8.log`.

## Commands and results (final code)
- `node --test test/upload-diagnostics-unit.test.js test/upload-diagnostics-integration.test.js test/browser-launcher-unit.test.js test/dependency-security.test.js`: 25/25 pass (23/23 before AC8).
- `QA_CHROME=… node --test --test-global-setup=test/browser/global-setup.js --test-name-pattern="263|late upload" test/browser/network.browser.test.js`: 7/7 pass (5/5 before AC8).
- `QA_CHROME=… npm run test:browser`: 72/72 pass in each of the 5 full runs in `runs.log` (70/70 in `runs-ac7.log`, 69/69 before AC7).
- `npm test` (AC8 code): load 182–196: 1741 tests, 1695 pass, 2 fail, 1 cancelled, 43 skipped. The cancelled test is `29 end-to-end: CLI replays every golden case…` at its 180 s limit (F4). The failures are `C2L integration: SIGKILL after the claim…` (known, above) and `C3R #18 integration (real processes): a stale lock left by a dead archiver…`, which passed 3/3 when `test/cycle3-claude-review.test.js` was rerun alone. Neither touches the changed code, which is `public/`, `test/` and `specs/` only.
- `npm test` (AC7 code, load 190–210): 1739 tests, 1692 pass, 3 fail, 1 cancelled, 43 skipped. None of the failures touches the changed code, and all of them are load-sensitive. `29 end-to-end: CLI replays every golden case…` hits its 180 s limit (cancelled; pre-existing on main, #243 converge F4). `C2L integration: SIGKILL after the claim…`, `integration: medication proposal stays pending until expire…` and `OBS-01 integration AC1: a hanging clinic binding check…` each fail intermittently. Rerunning `test/cycle2-lease.test.js test/obs01-metrics-integration.test.js test/mcp-approval.test.js` 3 times gave 1 failure, 0, then 1 on this branch, and 1 (`OBS-01`), 0, then 0 on a clean 26c825f checkout. The failures are present without this change.
- `git diff --check`: clean.

## Not done (out of scope)
Fixing the flake (issue criterion 2) and the 20-run gate (criterion 4). No budget, timeout or retry was changed.
