# #262 tasks

- [x] T0 Read the constitution, the plan (`docs/plans/next-priority-stories-163-167-262-264.md`), #262, #243 converge F1 and the #243 runner (`origin/r17-243:test/browser/chrome.js`). Trace the main harness (per-test `--dump-dom`) and the app timers (`public/app.js:1250` at 1.5 s, `public/agents.js:51` at 15 s).
- [x] T1 Spec Kit: `spec.md`, `clarify.md`, `plan.md`, `tasks.md`, `checklist.md`.
- [x] T2 Seam: `test/helpers/chromePage.js` with `--dump-dom` semantics over `--remote-debugging-pipe` (`684d342`, `a2dd456`).
- [x] T3 Red, **unit** (AC1, AC2, AC3): `test/chrome-page-progress-unit.test.js`, 10 tests with a fake DevTools protocol (forced stall, done state, pending request, budget path, idle or waiting report, Chrome exit, abort, bounded probe, late DOM read during the probe).
- [x] T4 Red, **integration** (AC1, AC2, AC3): `test/browser/chrome-page-progress.browser.test.js`, 4 tests with real Chrome and a controllable server. This reproduces the stall: the page is done at 3.4 s of virtual time and hits its 8 s limit.
- [x] T5 Red, **end-to-end** (AC1, AC2): `test/browser/conversation-viewer.browser.test.js` `262 e2e`. The admin conversation page runs through the normal fixture with slowed polls. On the seam it is read at 15059 ms of virtual time.
- [x] T6 Red evidence: `evidence/red.log` and `evidence/red-deadline.log`.
- [x] T7 Implement `done`, the single-claim outcome, the idle or waiting report, the exit and abort failures, and bounded cleanup (`805a6a1`, `8fe418c`).
- [x] T8 Fixture: conversation-viewer uses `loadPage` with `done`, and the relay answers a poll left behind with 502 (`ebc715c`, `f8bf572`). Diff: `git diff afb9b0f 4827c1a -- test/browser/conversation-viewer.browser.test.js`.
- [x] T9 Green: `evidence/green.log`, `evidence/stress.log` (15/15), `evidence/npm-test.log` (0 fail), `evidence/browser-suite-run1.log` and `evidence/browser-suite-run2.log` (legacy `--dump-dom` failures only after 4827c1a; see converge N1).
- [ ] T10 AC5: 20 consecutive full `npm run test:browser` runs on the final integrated commit (Codex).
- [x] T11 `converge.md`.
