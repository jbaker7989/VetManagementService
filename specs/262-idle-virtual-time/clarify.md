# #262 clarify

- **Which harness?** Main still launches a Chrome per test with `--dump-dom`. The #243 shared runner is unmerged. Decision: add a minimal pipe-based runner (`test/helpers/chromePage.js`) and move only `conversation-viewer` onto it. Other browser files stay on `--dump-dom` until #243 lands, and #243 can replace `launchChrome` with its shared Chrome without changing `pageDump`.
- **Is a "done" state a timing guess?** No. The harness already writes its result attribute. The runner reacts to that attribute as an event (a MutationObserver and a DevTools binding) and never sleeps or polls.
- **Late-upload semantics (`network.browser.test.js`).** That file does not use the runner. In the runner, a page without `done` keeps the budget-only behaviour, so tests that need late effects after their marker simply omit `done`.
- **Budgets.** Unchanged: 15000 ms virtual and 30000 ms real for conversation-viewer. No retry. The launch, page and DOM read share the real-time limit. Cleanup has its own bounds.
- **Hermetic network.** The runner maps every host except 127.0.0.1 to NOTFOUND (#243 fix 2), so Google Fonts cannot hold virtual time.
- **#264 overlap.** #264 extracts the conversation-viewer fixture. The fixture integration is isolated in commits `ebc715c` and `f8bf572`, and `git diff afb9b0f 4827c1a -- test/browser/conversation-viewer.browser.test.js` shows its diff.
- **Did the reported page reach its done state before the stall?** The #243 run predates its page-state diagnostics, so this is unknown. If the page was not done, the fix still gives a bounded failure that says "idle" or "waiting" (R4).
