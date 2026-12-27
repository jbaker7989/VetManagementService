# Tasks: #243

- [ ] T1 Read the issue, the round-17 plan section, round-15 N2 and the constitution; reproduce on this host (spec.md root cause, `evidence/baseline.log`).
- [ ] T2 Unit `test/browser-launcher-unit.test.js` (no Chrome, runs in `npm test`):
  - `243 unit (AC2): test:browser runs the shared-Chrome global setup at default runner concurrency`
  - `243 unit (AC2): no browser test file starts Chrome itself; every page goes through dumpDom`
  - `243 unit (AC2/AC3): launch flags are headless, use an ephemeral DevTools port and the given profile, and never dump-dom`
  - `243 unit (AC2): a page follows Chrome's dump sequence and its context is disposed`
  - `243 unit (AC3): a page that never spends its budget fails once at its limit with URL, budget and limit, without a retry`
  - `243 unit (AC3): a Chrome error during a page is reported once and the context is still disposed`
- [ ] T3 Integration `test/browser/chrome-launcher.browser.test.js` (real Chrome, real runner flags, synthetic page):
  - `243 integration (AC1/AC2/AC3): simultaneous test files share one Chrome, every page completes and no Chrome is left running`
- [ ] T4 E2E `test/browser/runner-e2e.browser.test.js` (the `test:browser` runner over real browser test files, including the issue's `rx-outage`):
  - `243 e2e (AC2/AC3): the test:browser runner passes real browser files with one Chrome and leaves nothing running`
- [ ] T5 Behaviour-preserving extraction: move the 20 files' `execFile(QA_CHROME, …)` calls into `dumpDom` in `test/browser/chrome.js` (still one Chrome per page). Run T2–T4 red; record `evidence/red.log` (AC1).
- [ ] T6 Implement the shared Chrome (`launchChrome`, `dumpDom` over DevTools, `global-setup.js`, `package.json`). T2–T4 green; record `evidence/green.log`.
- [ ] T7 20 consecutive full `npm run test:browser` runs with `evidence/runs.sh`; record `evidence/runs.log` (AC4).
- [ ] T8 `npm test`, `git diff --check`; converge.md.
