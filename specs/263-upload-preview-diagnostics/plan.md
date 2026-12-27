# Plan: #263 diagnostics

## Static-asset architecture (inspected)

- `public/` is served by `express.static` as native ES modules (`app.js` imports `./agents.js`, `./paging.js`, `./history.js`); there is no bundler.
- CSP (`lib/securityHeaders.js`): `script-src 'self'`, so a CDN is not an option.
- The browser test harness (`runReviewFixture` in `test/browser/network.browser.test.js`) serves `index.html` and a fixed list of modules from its own server, so any new module must be added there too.
- tslog 5.5.1 ships `esm/index.browser.js` (31 files, relative imports only) and a `browser/index.js` IIFE. The ESM build is used so it can be imported dynamically from a module.

## Design

1. `public/diagnostics.js` (no DOM access at import time, importable in Node):
   - `diagnosticsEnabled(storage)`: true only for `vetDiagnostics === "upload"`.
   - `sanitizeFields(fields)`: allow-list of keys and value types; `eventType` and `errorName` mapped onto fixed sets, anything else becomes `"other"`.
   - `createPhaseLog({ logger, now })`: returns `mark(phase, fields)`; each call logs one tslog record whose first argument is `{ seq, phase, atMs, sinceStartMs, sincePrevMs, ...sanitizeFields(fields) }`.
   - `createUploadDiagnostics({ storage, now, loadTslog, target })`: returns a no-op tracer when disabled (tslog never imported). When enabled, builds a tslog `Logger({ type: "hidden", stack: { capture: "off" }, mask })`, attaches a transport that stores only the first argument of each record (not `_logMeta`, which holds host and path data) in `target.__vetDiagnostics.events`, and returns `flow()` to start a per-upload tracer.
2. `public/app.js`: create the diagnostics once (`await`ed only when enabled), and in `handleFile`/`readStream` call the tracer at file read start/finish/error, request start, response, stream start, each NDJSON event (type only), stream finish/error, preview render start/finish. `readStream` takes an optional `trace` callback, so chat is unchanged.
3. `server.js`: `app.use("/vendor/tslog", express.static(<tslog>/esm, { index: false }))`, resolved through `import.meta.resolve`-free path from `node_modules`.
4. `test/browser/chrome.js`: `pageDump(..., { onDiagnostics })`. On budget expiry it evaluates the page clock and `window.__vetDiagnostics?.events`, and passes `{ outcome: "budget-expired", budgetMs, realElapsedMs, virtualNowMs, inFlight, pageEvents }` to `onDiagnostics`; on the real-time limit it does the same with `outcome: "limit"`. In-flight entries are `METHOD /path` with no query.
5. `test/browser/network.browser.test.js`: `runReviewFixture` serves `/diagnostics.js` and `/vendor/tslog/*`, and accepts `onDiagnostics`. The late-upload test opts in and records the report with `t.diagnostic`.

## Tests (constitution III)

See tasks.md. Unit: sanitizer, phase log through real tslog, opt-in, harness expiry report. Integration: the real app serves the tslog browser graph and `diagnostics.js` under its CSP and a default page does not reference it. E2E: real Chrome through the harness, a full upload produces the ordered events with timing and no sensitive values; error paths in real Chrome.
