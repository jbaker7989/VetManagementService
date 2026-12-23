# Convergence: #102

Implementation follows round 3 section 2 and K3. Exact 190/365 boundaries stay
allowed; warning starts at 191, blocking at 366. UTC calendar dates avoid clock
hour and DST off-by-one behavior. Future source dates clamp to age zero;
malformed/missing dates fail closed. Positive safe whole-day config is validated
at app construction before serving any clinic request.

The HTTP gate uses the existing audited switched-off denial path. It runs before
workflow/model/A2A writes, and passes one age snapshot to the real agent. The
agent also checks age before A2A work for standalone use. Validation JSON stores
stale without changing the hash-covered message schema. Success and agent-error
responses carry catalog metadata. The specifically required blocked response
retains its exact error/asOf shape. Readiness reports age for ready and unavailable
storage without altering existing status codes; liveness is unchanged.

Status retains deployment/clinic enabled and adds catalog.blocked/error/asOf so
the existing app loader still imports the Ask Rx UI, which shows a disabled
button and the reason. The panel rechecks status when opened and correctly
renders an expiry error if the catalog crosses the threshold during a session.
Stale result cards and plain text show the exact requested administrator warning.
Both smoke modes record a warning (with ok true) while stale and fail blocked
age without writing synthetic records. Source date and clock are injectable.

No new routes, dependencies, settings, issue updates, catalog rewrites or clinic
memory changes. Only section-owned implementation files, new files and tests
changed. Legacy exact-envelope tests now check old fields exactly plus the exact
additive catalog metadata via a shared test helper.

## Test evidence

Failing-first: age/API/agent 0/10, smoke 0/1, Chrome 0/2, all failed for the missing
feature. Focused age/API/agent after implementation: 10/10; combined age/smoke:
19/19; Ask Rx browser: 6/6. Regression follow-up after additive contract assertion
updates: 47/47. Intermediate broad regression selection: 87/92 before the final
assertion corrections. Initial full npm test: 563/579 with 15 old envelope
assertion failures and 1 process-crash child stdout race; the crash test passed
on the targeted rerun without changes to its implementation or test.

- Final `npm test`: 579/579, 1 suite, no failures/skips/cancellations, 37.89 seconds.
- `npm run test:eval -- --replay`: 36/36, capture 100%, safety 100%.
- `npm run test:eval -- --suite rx --replay`: 23/23, all metrics 100%.
- `QA_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" npm run test:browser`: 23/23, no failures/skips/cancellations.
- `git diff --check`: clean.

Spec Kit clarify/checklist/analyze: no unresolved contract questions; ACs are
mapped in tasks.md and verified by unit, real HTTP/SQLite, real A2A and browser
coverage. No owner action required for this story. One local co-authored commit;
no push or PR. Branch: jbaker7989/r3-102.

## Files changed

Implementation: `.env.example`, `server.js`, `lib/rx/catalogAge.js`,
`lib/rxAgent.js`, `public/rx.js`, `public/styles.css`,
`scripts/smoke-prescription.js`, `docs/devops/multi-agent-rx.md`.

Tests: `test/rx-catalog-age.test.js`, `test/rx-switch-and-smoke.test.js`,
`test/browser/ask-rx.browser.test.js`, `test/helpers/catalog-contract.js`,
`test/ask-rx-route.test.js`, `test/ask-rx-ui.test.js`,
`test/bug25-clinic-binding.test.js`, `test/duplicate-identifiers.test.js`,
`test/health.test.js`, `test/legacy-history-e2e.test.js`,
`test/multi-agent-rx.test.js`, `test/rx-recommendation.test.js`.

Spec Kit: `specs/102-rx-catalog-age/spec.md`, `plan.md`, `tasks.md`, `converge.md`.
