# #243 Stabilize the browser suite's headless Chrome launches

**Issue:** [#243](https://github.com/jbaker7989/VetManagementService/issues/243) · **Round:** 17 · **Priority:** P2 · **Points:** 1 · **Labels:** bug, tech-debt
**Plan:** `docs/product/02-planning-and-alignment/plan-development-rounds-17-18.md`, section "#243 — Stabilize browser suite headless Chrome launches". Test infrastructure only: no change to `lib/`, `public/` or `server.js`.

## Story
As a maintainer, I want `npm run test:browser` to pass reliably when test files run in parallel, so a failure means the app is broken and not that Chrome started or stopped slowly.

## Acceptance criteria
Issue criteria (I1 to I3), then the round plan's traceable criteria (AC1 to AC4).

- **I1** Find the cause, for example concurrent Chrome startup on macOS or the dump timeout being too tight.
- **I2** Fix it with a deterministic change, such as capping `test:browser` concurrency or sharing one Chrome per file, rather than only raising the timeout. If the timeout is raised, explain why that is enough.
- **I3** 20 consecutive full `npm run test:browser` runs pass, with the command and machine recorded.

- **AC1 (cause)** The cause is shown by an automated reproduction through the real launcher, not by inference alone (refines I1).
- **AC2 (deterministic fix)** Every browser test reaches Chrome through one shared launcher. The number of Chrome browser processes a `test:browser` run starts is fixed (one) and does not grow with the number of test files, tests, or runner concurrency. No timeout is raised; each page load keeps a bounded real-time limit and fails with an attributed error (refines I2).
- **AC3 (no masking)** No automatic retry. A page that does not finish fails its test once, with the URL, virtual-time budget and time limit in the message. Chrome is not left running after the run, after a page timeout, or after the runner exits (refines I2; plan edges).
- **AC4 (evidence)** 20 consecutive full `npm run test:browser` runs, zero failures, with the command, commit, machine and load recorded (refines I3).

## Required automated tests (plan)
- **Unit:** the runner configuration and launcher configuration (the `test:browser` script uses the shared-Chrome global setup; no browser test spawns Chrome itself; launch flags; the dump protocol and its failure attribution against a scripted DevTools peer).
- **Integration:** the actual launcher under simultaneous demand from as many test-file processes as the runner starts at once, against real Chrome.
- **End-to-end:** the real `test:browser` runner command over real browser test files: all pass, one Chrome launched, nothing left running; plus the 20-run evidence.

## Root cause (confirmed by reproduction, see `converge.md`)
Each of the 20 browser test files started its own headless Chrome per test (`execFile(QA_CHROME, ['--headless', … '--dump-dom', url])`), 60 launches per run, with `node --test` running up to `availableParallelism() - 1` (9 here) files at once. Each launch pays cold start and a full browser shutdown. Under host CPU pressure both stretch:
1. **Teardown watchdog.** Chrome prints the DOM, then its shutdown overruns Chrome's own teardown watchdog: `Teardown watchdog expired; recording dump and terminating.` and exit code 2. `execFile` rejects on the non-zero exit even though the page finished and the DOM is complete. This was the most common failure on this host.
2. **Launch timeout.** Startup plus the page's virtual-time run does not finish inside the call's real-time limit (18–40 s), so `execFile` kills it (`killed: true`), the failure the issue saw in `rx-outage`.
3. **Orphans.** A killed `--dump-dom` Chrome can outlive the kill (one survived 14 minutes reparented to launchd), adding load to later launches.
Capping runner concurrency alone does not remove 1 or 2: a serial run (`--test-concurrency=1`) on the same host still failed 10 of 63 tests and took 6 minutes.
