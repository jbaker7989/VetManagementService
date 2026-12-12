# Converge #16

Status: implementation committed on jbaker7989/c1-audit-staff (base 6abdea3). NOT Done: the real-boundary tests (I1, I2, E1, E2) need #15's durable createStore interface, and Codex integration and review gates are still pending.

Environment: Node v24.20.0, npm 12.1.0, macOS. All data is synthetic, and no credentials are logged (the bearer tokens are synthetic test fixtures and are never printed).

## RED (before production changes) — evidence/red.log
`node --test test/http-audit-unit.test.js test/http-disclosure.test.js test/staff-access-audit.test.js` → 9 tests, 0 pass, 9 fail. The unit file has 4 tests but fails as a single file-level failure, ERR_MODULE_NOT_FOUND for lib/httpAudit.js. Each failure had the expected cause:
- H1: response sent before the append committed ("no response bytes before the audit append commits").
- H2: /api/patients returned 200 during the audit outage.
- H3: no requestId in the mutation context.
- H4: staff session issued (302) without a durable login event.
- I1, I2, E1: `listAuditEvents is not a function` (#15 absent).
- E2: 105 rows returned in one response (unbounded).

## GREEN — evidence/green-focused.log (committed code, no shim)
- `node --test test/http-audit-unit.test.js test/http-disclosure.test.js` → 8/8 pass.
- `node --test test/staff-access-audit.test.js` → 0/4. Expected until #15 integrates (`listAuditEvents`/`appendAuditEvent` missing on createStore).

## Pre-integration simulation (NOT durable evidence)
An uncommitted JSONL stand-in for #15's appendAuditEvent/listAuditEvents/getAuditHealth (evidence/simulation-shim.store.diff) was applied to lib/store.js temporarily, then reverted.
- `node --test test/staff-access-audit.test.js` → 4/4 pass (evidence/simulation-real-boundary.log). I1 used the read-only fallback because the shim has no SQLite file.
- `npm test` → 151 tests, 151 pass, 0 fail, 0 skipped (evidence/simulation-full-suite.log). That is the 139 baseline plus 12 new.

## Full suite on committed code without #15 — evidence/pre-integration-full-suite.log
`node --test --test-timeout=30000 test/*.test.js` → 151 tests, 111 pass, 40 fail. Every failure comes from the intended fail-closed behavior on a store without the durable audit interface: 503 instead of 200/302/400/404/500, or downstream undefined values from those 503s. Without the timeout, approval-security.test.js hangs after its mid-test failures leave 5-minute approval timers pending. The same tests pass under the simulation.

## Docker and browser
Not run in this lane. Both use the real default store, so readiness and protected reads fail closed (503) until #15 is integrated. Codex runs `npm run test:docker` (baseline 18/18) and `npm run test:browser` after integration.

## Remaining gates and limitations
- [ ] Codex integrates #23 → #15 → #16, then runs the focused #16 tests (I1/I2/E1/E2 must pass against real #15 storage; I1 holds the SQLite write lock when a SQLite file exists), plus npm test and npm run test:docker.
- [ ] Reconcile the input shape and health assumptions in clarify.md 1–3 against #15's final validator.
- [ ] Independent Claude review.
- Limits: the UI reads only the first 100 rows (no UI paging; public/ is outside ownership). Per-tool disclosure scope inside agent turns is deferred to #17. Approve has no causation link (needs approvalGate). Contact 404 lookups are not recorded. No history/export endpoint (#19).

---

# Follow-up converge (coordinator review of d0c15de)

Commits: 26e032d (UI paging, request_rejected, contact 404, no suppression, per-row intake IDs), c685973 (align rejection reasons with #15's vocabulary). Ownership was extended to public/app.js and lib/intake.js. No storage-lane files were changed.

## RED before the fixes
- evidence/followup-red.log at d0c15de:
  - `node --test test/ui-paging.test.js test/http-audit-unit.test.js test/http-disclosure.test.js` → 11 tests, 7 pass, 4 fail. Failures: the ui-paging file (public/paging.js missing), U3 (expected 150 denial events, got 60), U4 (inventory has no request_rejected or rejections), H5 (no durable event for 415). H6 passed: it guards existing behavior.
  - Browser, with QA_CHROME set to Google Chrome: B1 failed with `data-patient-rows="100" data-last-patient="missing"`, the reported defect. B2 failed on the pre-#15 fail-closed 503.
  - I3 failed: no listAuditEvents before #15.
- evidence/followup-intake-red.log: `node --test --test-name-pattern="operation ID" test/intake.test.js test/http-disclosure.test.js` → 2 fail. H7 committed 1 of 2 rows (REQUEST_CONFLICT on row 2); U7 hit the same conflict.

## GREEN
- Lane, no #15, captured at 26e032d before the reason-vocabulary change (evidence/followup-green-focused.log):
  - focused unit and HTTP tests: 12/12;
  - browser: 8/10, where B2 and the legacy real-store browser test need #15;
  - staff-access-audit: 0/5, needs #15.
- Lane at c685973: `node --test test/ui-paging.test.js test/http-audit-unit.test.js test/http-disclosure.test.js` → 13/13 (including H7). The U7 unit test passed after the intake fix.
- **Real #15 code**: a throwaway detached worktree at f09b0a4 with this lane merged (merge e4b26b8, scratch only, not committed anywhere). Results are in evidence/scratch-realstore-integration.log:
  - focused #16, #15 storage-e2e and intake tests: 34/34. I1 held the real SQLite write lock (outage, about 26 s busy timeout). I3 persisted the 415 and the contact 404. The #15 upload-confirm E2E passes.
  - `npm test`: 178 tests, 178 pass, 0 fail, 0 skipped.
  - `QA_CHROME=… npm run test:browser`: 10/10, including B2 (105 real patients rendered).
- Docker (scratch real-store merge, Docker 29.10.1): `npm run test:docker` → 18 tests, 18 pass, 0 fail, 0 skipped (evidence/scratch-realstore-docker.log).
- Simulation-shim logs (followup-simulation.log, 156/156 and 10/10) predate the intake fix and are superseded by the real-store run.
- Pre-integration full suite on the lane (followup-pre-integration-full-suite.log, 156 tests, 115 pass, 41 fail) shows only the intended fail-closed 503s. That run predates the intake tests.

## Gaps that genuinely belong to #17 (agent, MCP and workflow tracing ACs)
1. Per-tool record scope and outcome inside agent turns (lib/tools.js, MCP server). #16 records the turn's intent before any streamed byte.
2. causationId from the #16 review event into the approved store transaction. This needs lib/approvalGate.js; #17 AC1 links proposal, decision and committed change. The review event already carries the decision identity: action, approval_action target ID, decision, reviewer, requestId.
3. Background job events (scheduled backup) are still diagnostic.

No other #16 acceptance criterion is deferred.

## Remaining gates
- [ ] Coordinator integration branch: focused tests, npm test, npm run test:docker, browser.
- [ ] Independent Claude review.
