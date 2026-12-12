# Converge #15

Status: implemented by Claude in lane jbaker7989/c1-audit-atomic on base 6abdea3. Codex integration, independent full-suite runs and independent Claude review are still pending. Done is not claimed.

## Environment
Node v24.20.0, npm 12.1.0, Docker 29.10.1 (darwin). Synthetic data only, no credentials in logs.

## RED (before production code)
Command, run in a scratch worktree at base 6abdea3 with only the new test files added:
`node --test --test-timeout=30000 test/audit-events.test.js test/storage-authority.test.js test/storage-e2e.test.js`
Result: 17 reported, 0 pass, 17 fail (evidence/red.log). Expected reasons:
- The bug-first test `15-A RED reproduction` reproduces the defect. The change-log append fails after `patients.json` was rewritten, so the mutation is rejected but persists: `'After' !== 'Before'`.
- Other integration tests fail because there is no `audit_events` table, `mutatePatient`, `appendAuditEvent` or migration.
- The unit file fails because `lib/auditEvents.js` does not exist.
- E2E fails because there are no events and no `export-events`.
Note: the reproduction test was adjusted once (open/migrate before breaking the change-log path) and RED was re-captured; red.log is the final run.

## GREEN
- `node --test test/audit-events.test.js test/storage-authority.test.js test/storage-e2e.test.js`: 20 tests, 20 pass, 0 fail, 0 skipped (evidence/green-focused.log).
- `npm test`: 159 tests, 159 pass, 0 fail, 0 skipped. Baseline was 139, plus 20 new (evidence/full-node-suite.log).
- `npm run test:docker`: 18 tests, 18 pass, 0 fail, 0 skipped (evidence/docker-suite.log). The read-only volume and malformed-legacy-volume readiness tests pass through the new authority.
- `npm run test:browser`: not run. It needs a browser environment and #15 changes no UI.

## Pre-integration compatibility (scratch worktree only; nothing cherry-picked into this lane)
This lane plus #23 (98edb61) plus #16 (d0c15de), `npm test`: 176 tests, 175 pass, 1 fail.
- #23 duplicate-identifier tests pass. Legacy-validation failures keep the generic validator message (`LEGACY_INVALID`).
- All #16 real-store tests pass (staff-access-audit, http-disclosure, audit-identity OIDC), including the audit-outage 503 test, which holds a real SQLite EXCLUSIVE lock.
- The one failure is `#15 e2e 15-A/B: HTTP structured upload confirm...`. #16 server.js passes a single HTTP `requestId` to `commitIntake`, which performs one mutation per row. Rows after the first get `REQUEST_CONFLICT` and are reported as rejected. Fix outside #15 ownership: derive a per-row key, e.g. `${requestId}.row-${row}`, in lib/intake.js or server.js, or omit requestId for multi-mutation calls.

## Legacy test adjustments (architecture change)
In test/health.test.js, two readiness tests now corrupt and repair rows in the authority instead of editing projection JSON. A pre-import malformed-JSON case is kept. test/helpers/app.js now closes the store connection. The original guarantees still hold: generic 503 on malformed stored rows for both aliases and HEAD, /livez 200, and recovery after repair.

## Residual limits
- The synchronous busy wait (up to 5 s) blocks the event loop while another connection holds the write lock.
- Projections can lag after a post-commit crash until the next write or start.
- Local volume only: no independent immutable store and no retention claim.
- Approval decision → mutation causation linking needs lib/approvalGate.js (outside ownership). Reviewer and initiator are already carried into the event.

## Review fix: replay bound to clinic and principals (after integration 07cafdc)
Finding: `mutate` fingerprinted only operation+input, and the pre-transaction replay ran before `resolveEventClinic`. A south actor (or a different north principal) reusing a north `requestId` with the same input received the prior protected record and event.
- RED: `node --test --test-name-pattern="regression" test/audit-events.test.js test/storage-authority.test.js` at f09b0a4 with the regression tests only: 3 reported, 1 pass, 2 fail (evidence/red-replay-principal.log). The south replay succeeded (`Missing expected rejection ... AUDIT_CLINIC_MISMATCH`), and `operationFingerprint` did not exist. The appendAuditEvent regression already passed (append was not affected).
- Fix: validate bound clinic for actor/initiator/reviewer before any replay; the idempotency fingerprint now binds clinicId and normalized actor/initiator/reviewer (`operationFingerprint`).
- GREEN: focused `node --test test/audit-events.test.js test/storage-authority.test.js test/storage-e2e.test.js` 23/23 (evidence/green-replay-principal.log); `npm test` 162/162, 0 skipped (evidence/full-node-suite-replay-principal.log). The same authorized retry still replays in-process and after restart. Docker was not rerun: the change is store logic only, with no image or runtime change.
