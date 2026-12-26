# Tasks: #232 Preserve audit evidence when expiry is interrupted

Legend: [x] done. Each test task names the AC it proves (constitution III).

## Spec
- [x] T1 Write spec.md (G1 to G3 verbatim, AC1 to AC3 from the round plan, root cause, clarifications), plan.md and checklist.md.

## Red (tests first, base `lib/` unchanged)
- [x] T2 Add the fixture `test/helpers/auditFault.js`: a real SQLite `RAISE(ABORT)` or PostgreSQL `RAISE EXCEPTION` trigger on `audit_events` for `workflow.proposal_terminal` only. The PostgreSQL fixture exposes its schema owner connection.
- [x] T3 **Unit** `test/approval-expiry-recovery-unit.test.js` (AC1, AC2, AC3): finalized; pending retry (durable, visible, ineligible, not cancellable, live work) then finalized once; already finalized with no second append; token fencing and lease lapse; dropped and legacy rows; the original agent turn is answered.
- [x] T4 **Integration** `test/approval-expiry-recovery-integration.test.js` × SQLite and PostgreSQL (AC1, AC2, AC3):
  - reproduction with the pre-#232 API: a failed append must neither count nor lose the row;
  - a failed append, a second failed sweep on the other process, restart recovery closing 0, then two racing sweepers producing exactly one `expired` terminal with the proposal's causation, no row left and the patient unchanged;
  - a process stopped after its claim: recovery closes 0, the lease is fenced, the claim is finalized as `expired` after the lease lapses, not `cancelled`.
- [x] T5 **E2E** `test/approval-expiry-recovery-e2e.test.js` (G1 to G3): the real server, a chat proposal from the stub model, a trigger fault during the server's own expiry, SIGKILL, fault removal and restart. Checks: one `expired` terminal with causation, still 404 to approve, no patient written, closed-code diagnostics.
- [x] T6 Run red on the base and save `evidence/red.log`. All 13 fail. The reproductions fail with `actual: 1, expected: 0` on both adapters, and the e2e fails at "the expiry decision is durable".

## Green
- [x] T7 Add the `claimExpired`, `finishExpired` and `releaseExpired` primitives and the claimed-row take guard (durable and memory).
- [x] T8 Expose `expiryClaim` beside `item` in pending store entries and add the pass-throughs.
- [x] T9 Gate: `settleExpiry`, `expireDue`, `sweepExpired` counting only finalized expiries, the timer path through the same claim, `settledElsewhere` honoring a claim, and `terminalFailure` on `finish`.
- [x] T10 New tests green (13/13). Targeted regression of 76 files and 645 tests on SQLite and PostgreSQL. 10 consecutive stability trials. Save `evidence/green.log`.

## Converge
- [x] T11 Write converge.md: AC-to-test results, implementation choices, findings and coordination notes for #234 and #188.
