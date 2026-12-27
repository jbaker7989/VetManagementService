# Clarification record: #263 diagnostics

Resolved from the issue, the coordinator brief, the #243 converge record and the code. None needed the coordinator.

| # | Question | Decision | Basis |
| --- | --- | --- | --- |
| Q1 | How does the browser load tslog when `public/` is served as native ES modules with no bundler? | `server.js` serves `node_modules/tslog/esm` at `/vendor/tslog/`. Its browser entry `index.browser.js` and its 30 transitive files use relative imports only (checked by crawling). `public/diagnostics.js` loads it with `import("/vendor/tslog/index.browser.js")` only when diagnostics are enabled. | No bundler in the repo; CSP is `script-src 'self'`; brief forbids an unresolvable bare import. |
| Q2 | Production exposure? | Opt-in through `localStorage.vetDiagnostics = "upload"`; events kept in page memory only and allow-listed. Default pages never fetch tslog. Safe to ship, so not test-only. | Brief: opt-in, or test-only if unsafe. In-page, redacted, never transmitted. |
| Q3 | Dependency placement? | `tslog` exact-pinned (`5.5.1`) in `dependencies`, since the server serves it at runtime. The #67 range guard in `test/dependency-security.test.js` is updated to name it. | `npm ci --omit=dev` in the Dockerfile. |
| Q4 | What clock? | `performance.now()` in the page. Under `Emulation.setVirtualTimePolicy` this is the virtual clock, which is the quantity that ran out. The harness adds real elapsed time on its side, so the two can be compared per phase. | The failure is virtual time running ahead of real time. |
| Q5 | How do events reach the harness? | The harness evaluates `window.__vetDiagnostics.events` when the budget expires or the limit is hit, and hands the report to an `onDiagnostics` callback. The late-upload test records it with `t.diagnostic`, so a failing suite run carries the phases in its output. | No extra page network traffic (which would itself pause virtual time). |
| Q6 | In-flight URLs contain session IDs (`/api/actions?sessionId=…`)? | Reports keep method and path only; the query string is dropped. | AC3. |
| Q7 | Is the cause established by this story? | Only if a reproduction is captured with the new events, or a direct measurement shows virtual time advancing during one phase. Otherwise #263 stays open with the instrumentation in place. | Brief. |
| Q8 | (AC7) HTTP status vs phase status? | `status` is the phase status; the HTTP code is `httpStatus`. | Coordinator asked for success/fail per phase. |
| Q9 | (AC7) How can a stack identify a line without leaking? | Frames are reduced to `function@<last two path segments>:line:col`; non-identifier function names become `(anonymous)`, the page's own path `(page)`, non-http(s)/file URLs `(other)`. Messages are never kept. `callsite` is the first frame outside diagnostics.js at the logging call. | AC3. |
| Q10 | (AC7) Harness source id? | `test/browser/chrome.js#pageDump`, which `dumpDom` calls for every page; `dumpDom` itself only connects. | Code. |
