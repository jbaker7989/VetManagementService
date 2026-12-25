# Converge #35

Decisions: no credit balances are allowed; refunds require a later story. No per-role discount limit is introduced; that is a follow-up. Office charge uses the gross vet fee before discounts. Existing bills are not rewritten.

Implementation checked against each acceptance criterion below; coordinator accepted the browser environment exception and will rerun that gate.

Acceptance evidence:
- `test/discounts.test.js` unit validates signs for every charge type (including untyped legacy writes), reason bounds/whitespace, whole cents, gross office base, exact-zero totals, and a forged office line.
- Real-store integration confirms refused writes leave the old bill intact; legacy reads and non-cost updates preserve old negative charges.
- Tool → HTTP review → approval → persisted bill e2e verifies the preview equals the saved discount bill.
- `test/mcp-approval.test.js` uses actual MCP stdio transport for negative charges, missing reasons, credit balances and a valid discount.
- Chromium renders the actual approval card, highlighting discounts and escaping an HTML payload in the reason, with gross/discount/total amounts.

Shared contracts: only K3 is implemented; no asynchronous authority callbacks or port operations were added. No routes or environment variables were introduced. Existing negative-fee preview fixture is retained as a refused-before-proposal case and excluded from successful-save fixtures.

Completed gates so far: clinical replay 36/36, Rx replay 24/24, archive 16/16; no recordings changed. Initial browser run 21/30 passed with 9 Chrome timeouts/teardown failures; discount browser scenario passed. A retry with `--test-concurrency=1` also encountered Chrome process failures.

Full Node gate: 961 tests reported, 960 passed, 0 failed, 0 skipped, 1 existing TODO. Evidence: evidence/node.log. Actual MCP transport coverage passed. `git diff --check` passed.

Plan deviations: none in implementation scope. The browser suite is additionally retried with `--test-concurrency=1` because the first run showed Chrome process timeouts and teardown watchdog exits, including a passed scenario marker in the captured DOM. This changes only test execution scheduling.

Coordinator authorization (message msg_663fc3a79296): "Commit and report now." Coordinator attributes Chrome failures to five workers sharing one host and will run the full browser suite during branch validation. Stopped the retry after that instruction: 29 reported, 19 passed, 9 failed, 1 cancelled; discount scenario passed again. The cancellation is from stopping the retry, not a product failure.

Initial full browser failures (21 passed, 9 failed, 0 skipped):
- Ask Rx corrections/approval and confirmed prescription fields.
- Ask Rx loading, timeout, model/log failure, unverifiable, off and no-option states.
- Ask Rx stale catalog banner.
- History stale completions/errors/loading and cancelled fetches after changing order.
- Admin patient/closed-visit history, filters, paging, exports and clinic isolation.
- History escaping, stale pages, denial/unavailable/export refusal messages.
- Same-origin clinic data and protection from another local origin.
- Prescriber card with an unlinked prescriber.
- Prescriber card with multiple prescribers.

Additional retry failures: Ask Rx injection literal text/questions/options cap; unauthorized staff History denial; expired review session discovered by poll and by decision; generic denial/recovery after failed renewal. Full Chrome errors and scenario output are retained in evidence/browser.log and evidence/browser-retry.log. Most show 18–22 second process timeouts, CVDisplayLink errors or teardown watchdog exits; some DOM captures already contain passed markers.

Remaining work: coordinator browser validation under reduced contention. Implementation, all non-browser gates, specs, and local commit are complete; no push, PR, issue or recording changes.
