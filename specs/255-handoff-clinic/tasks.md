# Tasks for #255

[Issue #255](https://github.com/jbaker7989/VetManagementService/issues/255) · [Spec](spec.md) · [Plan and base](plan.md) · [Parent handoff](../056-agent-handoffs/spec.md) · [Historical evidence](../056-agent-handoffs/converge.md#review-follow-up-coordinator-findings-13-bugs-254-and-255)

## Requirements and red checkpoint

- [x] T001 Reconcile the issue, authoritative round plan, and candidate. Clarify actor validation, clinic binding, and the supported workflow service. Run the requirements checklist and cross-artifact analysis.
- [x] T002 (AC1–AC3) Add `255 unit` cases in `test/agent-handoff-unit.test.js` for absent, null, empty, malformed, and foreign clinic identity, with same-clinic staff, event-triggered service, staff-only and unbound controls.
- [x] T003 (AC1–AC3) Add `255 integration` cases in `test/agent-handoff-integration.test.js` for configured and datastore-bound handoffs on SQLite and PostgreSQL. Assert safe denial attribution, no hop or call, matching snapshot attribution on success, and invalid-root handling.
- [x] T004 (AC1–AC3) Add `255 e2e` in `test/agent-handoff-e2e.test.js` for missing, mismatched, and matching worker clinic after authenticated HTTP visit close. Check the resulting model calls, draft, messages, and audit records.
- [x] T005 (AC1–AC3, after T002–T004) Commit the tests-only checkpoint. Record behavior-level failures against the pinned candidate and replay the historical guard in a disposable checkout. [Red evidence](evidence/red.log)

## Green and convergence

- [x] T006 (AC1–AC2, after T005) Fix the handoff engine's use of the clinic binding and rerun the same story tests on both stores. [Green evidence](evidence/green.log)
- [x] T007 (AC1–AC3, after T006) Run the handoff and migration regressions, check the diff, and converge against the spec, plan, and tests. [Convergence and commands](converge.md) · [Regression evidence](evidence/refactor.log)
