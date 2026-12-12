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

---

# Integration follow-up (coordinator tree b827a8c = #25 d982d33 + #17 5fb1610 + #19)

Codex's focused run was 33/34. The failure was `audit-history-e2e.test.js:138`, `items.every(clinicId === "north")`.

## Root cause (reproduced: evidence/integration-red-b827a8c.log, 2 tests, 1 pass, 1 fail at line 138, exit 1)
With #25, `createApp` calls `assertClinicConfiguration` → `dataStore.getClinicBinding()` BEFORE `bindClinic`. `getClinicBinding` reads the SQLite authority. That first open runs the one-time legacy JSON migration while no marker exists yet, so `storage.migrate` (executor `system/storage-migration`) commits with `clinicId: null`.

On the lane branch, `bindClinic` wrote the marker first, so the same event was stamped `north`. The null value is genuine: that evidence was written before the volume was bound.

The #19 implementation already renders it correctly: `clinicId: null`, `clinicProvenance: "unbound_legacy"`. The test assertion was wrong to expect every item to carry `north`.

## Correction (test only; no production change; isolation unchanged)
The E2E now compares every disclosed item to the north volume's stored events:
- Null-clinic evidence must be returned as `clinicId: null`, `unbound_legacy`. It is never relabelled north.
- Bound evidence must be `north` and `bound`.
- The only unbound item is the pre-binding `storage.migrate`.
- No south event, including south's own unbound migration, is disclosed.

Cross-tenant filtering is unchanged: a non-null foreign clinic never matches. The existing integration test with a copied foreign row still covers that.

## Real #17 linkage through normal HTTP (new E2E)
New test: "AUD-019 end-to-end (+#17): an admin's HTTP chat run, proposal, approval and committed change are reconstructable through normal HTTP history".

It drives the combined code end to end:
- real OIDC admin sign-in, `POST /api/session` and `POST /api/chat`;
- the real #17 session tool wrappers (a scripted driver stands in for the LLM), the real approval gate, and `POST /api/actions/:id/approve`.

It then rebuilds the run only from `GET /api/audit/history` pages and checks:
- `run_start` (agent executor, admin initiator) is caused by the durable `agent_turn`;
- tool start/result, proposal, `approval_approve` (admin executor), `patient.update` (agent executor, admin reviewer, caused by the decision), `proposal_terminal` and `run_end` (success, caused by the run start);
- causal order follows sequence order, and all items are bound, versioned and north;
- the recordId, actorId and export views return the same events;
- no protected values appear.

It passed on first run against the combined tree. No implementation change was needed.

## Evidence (Node v24.20.0, npm 12.1.0)
- evidence/integration-green-focused.log: `node --test --test-timeout=120000` over the three lanes' focused files (audit-history unit/integration/e2e, http-audit-unit, agent-workflow unit/integration/e2e, bug25-clinic-binding) → **39 tests, 39 pass, 0 fail, 0 skipped**.
- evidence/integration-full-node.log: `npm test` → **230 tests, 230 pass, 0 fail, 0 cancelled, 0 skipped**.
- Docker and browser were not rerun here. The change is test and docs only; Codex reported browser 10/10 at b827a8c.

Commit: branch `jbaker7989/c2-tenant-history-int-fix`, based on coordinator b827a8c. It carries no other lane changes.
