# Tasks #16

- [x] Read issue, constitution and committed shared contract.
- [x] Map AC1–AC3 to named new unit, real datastore integration and normal-entry E2E tests.
- [x] Add tests before code and capture expected RED evidence (evidence/red.log).
- [x] Implement ACs with identity, error, retry and resource boundaries from shared plan.
- [x] Run focused green checks and record exact command/count/log evidence (converge.md).
- [x] Reconcile checklist, analysis and converge with implementation.
- [x] Follow-up: UI paging, every API rejection and contact 404 recorded, no denial suppression, per-row intake operation IDs (RED first: evidence/followup-red.log, followup-intake-red.log).
- [x] Claude scratch verification against real #15 (f09b0a4 merged in a throwaway worktree): focused 34/34, npm test 178/178, browser 10/10 (evidence/scratch-realstore-integration.log).
- [ ] Real-boundary tests green in the coordinator's integration branch (Codex; scratch run is not the integration gate).
- [ ] Codex independently runs integrated focused, full Node and Docker suites.
- [ ] Update issue Done with evidence, then independent Claude review/fix gate.
- [ ] Final cycle commit and ordinary push verified against remote SHA.

## AC → test map (12 new tests, 3 files)

| # | Level | File | Test name | AC |
|---|---|---|---|---|
| U1 | unit | test/http-audit-unit.test.js | AUD-016 unit: audit input allowlists metadata recursively and never keeps credentials, contacts, prompts or bodies | AC3 |
| U2 | unit | test/http-audit-unit.test.js | AUD-016 unit: disclosure scope and pages are bounded to the recorded maximum | AC2 (limits) |
| U3 | unit | test/http-audit-unit.test.js | AUD-016 unit: durable recorder awaits the datastore, rate-limits denials and never rejects | AC2, AC1 denials |
| U4 | unit | test/http-audit-unit.test.js | AUD-016 unit: every registered HTTP route is in the documented route inventory with its auth and audit class | AC1 |
| H1 | HTTP behavior (controlled audit store over real file store) | test/http-disclosure.test.js | AUD-016 http: protected bytes wait for the durable disclosure event to commit | AC2 ordering |
| H2 | HTTP behavior | test/http-disclosure.test.js | AUD-016 http: every disclosure route fails closed with a generic 503 when the audit append fails | AC2 outage, no unhandled rejection |
| H3 | HTTP behavior | test/http-disclosure.test.js | AUD-016 http: staff review and mutations link to the request without duplicate success events | AC1 review, FR8 |
| H4 | HTTP behavior | test/http-disclosure.test.js | AUD-016 http: authentication denials stay denied and staff login fails closed when audit is unavailable | AC1, AC2 |
| I1 | integration (REAL createStore) | test/staff-access-audit.test.js | AUD-016 integration: a real datastore audit outage blocks disclosure with a generic 503 and no protected bytes | AC2 outage, readiness |
| I2 | integration (REAL createStore) | test/staff-access-audit.test.js | AUD-016 integration: authentication and permission denials persist through the real datastore with trusted identity only | AC1, AC3 |
| E1 | E2E (real OIDC + HTTP + createStore reopen) | test/staff-access-audit.test.js | AUD-016 end-to-end: OIDC staff reads are durably attributed with actual scope and survive reopen | AC2, AC3 |
| E2 | E2E (machine bearer HTTP + createStore reopen) | test/staff-access-audit.test.js | AUD-016 end-to-end: machine reads are bounded to 100 recorded rows per page and each page is durably scoped | AC2 limits |

### Follow-up tests (ownership extended to public/app.js, lib/intake.js)

| # | Level | File | Test name | AC |
|---|---|---|---|---|
| U5 | unit | test/ui-paging.test.js | AUD-016 UI unit: collectPages follows every advertised page and refuses silent truncation | AC2 (no hidden records) |
| U6 | unit (static wiring) | test/ui-paging.test.js | AUD-016 UI wiring: patient, visit, roster and review-queue loads use the paging helper | AC2 |
| U7 | unit | test/intake.test.js | AUD-016 unit: commitIntake gives each row a deterministic operation ID linked to the request | FR12 |
| H5 | HTTP behavior | test/http-disclosure.test.js | AUD-016 http: every rejected API request and contact miss is durably recorded before its response | AC1, FR7, FR10 |
| H6 | HTTP behavior | test/http-disclosure.test.js | AUD-016 http: a rejection whose evidence cannot be written is still refused, never accepted | FR7 (regression guard; passed before the change) |
| H7 | HTTP behavior | test/http-disclosure.test.js | AUD-016 http: a multi-row upload confirm gives each row its own operation ID under the request | FR12 (reproduces REQUEST_CONFLICT) |
| I3 | integration (REAL createStore) | test/staff-access-audit.test.js | AUD-016 integration: rejected requests and contact misses persist through the real datastore | AC1, FR10 |
| B1 | E2E browser (Chromium, stubbed API pages) | test/browser/network.browser.test.js | Chromium shows every patient across advertised API pages instead of the first 100 | AC2/FR11 (RED: 100 rows, p-105 missing) |
| B2 | E2E browser (Chromium + real server/store) | test/browser/network.browser.test.js | Chromium loads more than 100 real clinic patients through the paged API | FR11 |

Modified own test: U3 now asserts 150 denials → 150 durable events (the previous suppression behavior was removed by design).
Legacy adjustment: approval-security "patient summary and deliberate contact route" filters success reads and asserts the contact 404 failure diagnostic (guarantees unchanged). The browser harness also serves /paging.js.

H1–H4 replace only `appendAuditEvent` and are HTTP ordering/fail-closed evidence, NOT persistence evidence. I1/I2/E1/E2 are the required real-boundary tests and depend on #15.

## Legacy expectation adjustments (architecture change, guarantees preserved)
- test/approval-security.test.js "sixth pending proposal ... failed approval writes return 500": still 500, body now generic `Internal server error` instead of raw storage text ("never send raw errors"); the agent-facing reason is still asserted.
- test/network-boundary.test.js Story 2 and readiness tests: fake stores gain `appendAuditEvent`/`getAuditHealth` because protected reads and readiness now require the durable audit interface; all denial, read-count, drain and liveness assertions are unchanged.
