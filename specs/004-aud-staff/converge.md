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
