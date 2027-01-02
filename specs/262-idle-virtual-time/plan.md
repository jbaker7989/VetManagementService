# #262 plan

1. Seam (`684d342`, `a2dd456`): `test/helpers/chromePage.js` contains `createPipeCdp` (NUL-framed DevTools messages on fds 3/4), `pageDump(cdp, url, { budget, timeout })`, `launchChrome` and `loadPage`/`dumpDom`. Behaviour matches `--dump-dom`: the DOM is read only at budget expiry. The pipe provides the protocol seam the fake-Chrome unit tests use.
2. Red (`5d6ad41`, `ebc715c`, `c445ef7`): unit tests with a fake protocol, an integration test with real Chrome and a server whose delays the test controls, and an e2e test through the conversation-viewer fixture. All run on the seam.
3. Fix (`805a6a1`, `8fe418c`):
   - `done` selector: `Runtime.addBinding` plus `Page.addScriptToEvaluateOnNewDocument` (a MutationObserver that calls the binding once), installed before `Page.navigate`.
   - The page waits on a race of `virtualTimeBudgetExpired` against `bindingCalled`.
   - Single-claim outcome: result, limit, pipe closed or abort.
   - An idle or waiting report.
   - Bounded `close()` that always kills the process group.
4. Fixture (`ebc715c`, `f8bf572`): conversation-viewer calls `loadPage(url, { budget: 15000, timeout: 30000, done: '[data-conversation-qa]' })`. The relay logs and can delay the background polls, and answers a poll that is left behind with 502.
5. Verification: the new tests, the affected files in a loop, one full `npm run test:browser` without retries, and `npm test`. Codex runs the 20-run gate.
