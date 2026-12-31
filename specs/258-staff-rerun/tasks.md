# #258 implementation tasks

- [x] T001 (AC1, AC3) Add a fixed-clock scheduling and held/running/provider unit in `test/ma15-durable-triggers.test.js`.
- [x] T002 (AC1–AC3) Add real SQLite and PostgreSQL cases in `test/ma15-recovery.test.js` for deferred reuse, current-source supersession, and concurrent first clicks on distinct connections. Verify pause, ordinary resume, and the audit counts.
- [x] T003 (AC1–AC3) Add authenticated staff/admin cases in `test/ma15-durable-triggers-e2e.test.js` for deferred reuse and supersession, global denial, and Off committing before the paused request audit.
- [x] T004 (AC1–AC3) Record red on the dispatched base and restore the historical waiting-job behavior in a separate red worktree for the scheduling reproduction. Commit the tests-only checkpoint before production edits. [Red evidence](evidence/red.log)
- [x] T005 (AC1, AC2) Commit switch admission, job selection/advancement, and the success audit with the existing authority writer in `lib/store.js`. Share the scheduling decision with `lib/agents/jobs.js` through `lib/agents/jobRecords.js`.
- [x] T006 (AC1–AC3) Verify green and regression suites. Record evidence and run converge. [Green](evidence/green.log), [refactor](evidence/refactor.log), [converge](converge.md)

## Overlapping Re-run correction

- [x] T007 (AC2, AC3) Commit the deterministic authenticated backoff race first in `test/ma15-durable-triggers-e2e.test.js`. Verify results through the staff run history and review queue. Check a later intentional request and an independent sign-in.
- [x] T008 (AC2, AC3) Add the writer barrier with independent connections in `test/ma15-recovery.test.js` on real SQLite and PostgreSQL. Assert the selected job, single draft, separate audited clicks and absence of runnable duplicate work. Unit-test the scope and fixed deadline in `test/ma15-durable-triggers.test.js`.
- [x] T009 (AC2, AC3) Run the new tests in red on the integrated tip plus the tests-only commit. Implement request correlation, durable receipts and expiry, then run green.
- [x] T010 (AC1–AC3) Verify the #258 backoff and switches, both #340/#341 focused suites, and migration/order coverage. Run Spec Kit converge and record commands, SHAs, versions, and outcomes. [Overlapping Re-run verification](converge.md#overlapping-re-run-verification)
