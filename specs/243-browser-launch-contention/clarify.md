# Clarification record: #243

Resolved from the issue, the round-17 plan, the round-15 N2 finding and reproduction on this host. None needed the coordinator.

| # | Question | Decision | Basis |
| --- | --- | --- | --- |
| Q1 | Runner concurrency cap or shared Chrome? | Shared Chrome: one headless Chrome per `test:browser` run, started by a `node --test` global setup, with each page in its own browser context (fresh cookies, storage and cache, like the old temporary profiles). Runner concurrency stays at the default. | A serial run still failed 10/63 (teardown watchdog and launch timeouts happen per launch, not only under parallel launch). One launch removes both per-test costs; the issue lists sharing as an accepted fix. |
| Q2 | How is `--virtual-time-budget` preserved? | Reproduce Chrome's own `--dump-dom` sequence over DevTools: navigate, on the main frame's `Page.frameStartedLoading` set `Emulation.setVirtualTimePolicy({policy: 'pauseIfNetworkFetchesPending', budget})`, on `Emulation.virtualTimeBudgetExpired` serialize the doctype and `documentElement.outerHTML`. Each test keeps its own budget. | Tests depend on virtual time (polling harness scripts and timers). |
| Q3 | What happens to the per-call real-time limits (18–40 s)? | Kept as the page's real-time limit, unchanged per call site. None is raised. On expiry the page's context is disposed and the test fails once with URL, budget and limit. | I2, plan "keep meaningful timeouts". |
| Q4 | Running a single browser file without `npm run test:browser`? | The helper starts a process-local shared Chrome when the global setup did not, and kills it when the process exits. | Developer workflow (`node --test test/browser/x.browser.test.js`). |
| Q5 | How does a test know how many Chromes were started? | `VET_CHROME_LAUNCH_LOG`, when set, gets one line per Chrome browser process the launcher starts. Test-only instrumentation in `test/browser/chrome.js`. | AC2 needs a countable signal. |
| Q6 | Process cleanup? | Chrome is spawned in its own process group with a temporary profile; teardown asks it to close (`Browser.close`), then kills the group with SIGKILL if it is still alive after 5 s, and removes the profile. | Orphan observed on this host. |
| Q7 | Load for the 20 runs? | The host as it is, with the other round-17 workers running (load average recorded per run). No artificial lowering. | I3 "machine recorded"; real conditions. |
