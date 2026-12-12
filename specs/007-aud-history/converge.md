# Converge #19

Status: implemented and committed on lane branch `jbaker7989/c2-tenant-history` (base 204a2d2). NOT Done. Done needs the following:
- coordinator integration in the order #25 → #17 → #19;
- independent coordinator runs of the focused suite, full Node, Docker and browser;
- the independent Claude review.

Environment: Node v24.20.0, npm 12.1.0, macOS (darwin). All fixtures are synthetic: tokens, OIDC subjects and patient data. No secrets appear in the logs, and absolute paths are redacted to `<repo>`/`<home>`.

## RED, captured before any production code (evidence/red.log)
`node --test --test-timeout=120000 test/audit-history-unit.test.js test/audit-history-integration.test.js test/audit-history-e2e.test.js test/http-audit-unit.test.js` → 11 tests, 3 pass, 8 fail, exit 1. Each failure had the expected cause:
- The unit file fails at file level with `ERR_MODULE_NOT_FOUND lib/auditHistory.js`.
- The 4 integration and 2 E2E tests fail with `VET_API_CLIENTS must contain ... valid permissions`: the `audit-read`/`audit-export` scopes did not exist.
- The inventory regression fails because `GET /api/audit/history` and `GET /api/audit/export` are not registered.
- The 3 passes are pre-existing AUD-016 unit tests.

An earlier run (overwritten) had the same failures, plus an E2E process that hung because the OIDC fixture leaked when `createApp` threw. The test's cleanup order was fixed before the RED above was recorded.

## Defect found during GREEN (bug-first regression)
A datastore read that came back short, and that a page cut off at its match limit, was treated as the end of history. The page was then reported `complete:true` with no cursor, so pagination silently stopped after the first page. The E2E caught it: the pages reconstructed `[1,2]` instead of `[1..5]`. A unit regression was added and failed first (evidence/red-short-read-regression.log: actual `{position:5, complete:true}`, expected `{position:2, complete:false}`). It was then fixed in `scanHistory`: a short read now counts as exhausted only when every row was consumed.

Two test expectations were corrected against the existing contracts, with no production change:
- `httpAudit.trustedActor` stores machine actors without `scopes`.
- `parseCsv` returns rows keyed by header, with no header row.

## GREEN
- Focused, evidence/green-focused.log: the same command → **18 tests, 18 pass, 0 fail, 0 skipped**, exit 0. This is 8 unit + 4 integration + 2 E2E new tests, plus 4 AUD-016 unit tests, one of which is the updated inventory regression.
- Full Node, evidence/full-node-suite.log: `npm test` → **209 tests, 209 pass, 0 fail, 0 cancelled, 0 skipped**, exit 0. That is the 195 baseline plus 14 new tests.
- The handler ordering/503 unit test and the ambiguous-principal assertion were added after the first GREEN. They are characterization tests and passed when added; they were not written test-first.
- Docker and browser were not run in this lane, because the feature adds no UI or container change. The coordinator runs `npm run test:docker` and `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser` after integration.

## AC → evidence
- **AC1** passes. Unit tests cover the filter, cursor, permission and scan rules. Integration covers explicit scopes, denials, selectors, the 10,000+ scan and repeated or changed cursors. The E2E covers an admin paging the full snapshot and a veterinarian being denied.
- **AC2** passes: the unit projection test, the integration test with foreign, unbound and legacy rows, and the E2E linked initiator/executor/reviewer with not-recorded links.
- **AC3** passes: the unit handler-ordering and CSV tests, the integration capture outage (real SQLite EXCLUSIVE lock → 503, no bytes), the over-limit export refusals with recorded 413s, and the E2E durable self-audit outside the snapshot plus cross-clinic denial.

## Files changed
- New: `lib/auditHistory.js`, three test files (`test/audit-history-*.test.js`), `test/helpers/audit-history.js`, `docs/security/aud-019-audit-history.md`.
- Limited edits: `lib/requestGuard.js` (scope set only), `server.js` (one import, one registration call), `lib/httpAudit.js` (two inventory entries), `test/http-audit-unit.test.js` (disclosure list), `README.md` (one permissions sentence), `docs/security/aud-016-http-route-inventory.md` (two rows).
- Not touched: store, sqlite, auditEvents, approvalGate, clinicBindingGuard.

## Dependencies and limitations
- **#17.** Linked runs are exercised with real v1 envelopes written through `mutatePatient` (initiator, reviewer, runId). The agent, MCP and background links from #17 appear in history only after #17 integrates. Integrated Done waits for #17.
- **Time filters.** `from`/`to` narrow results but not the scan, because there is no time index. Long histories need more cursor pages.
- **Per-request health check.** Each request runs `getAuditHealth()` (quick_check plus write probe). An outage costs the 5 s busy timeout before the 503. The integration outage test takes about 15 s.
- **Unsigned cursors.** They are validated rather than signed.
- **Export bounds.** An export is limited to a sequence window: at most 10,000 scanned and at most 1,000 returned.
- No UI was added. #18 retention and immutable archive remain unapproved and out of scope.
