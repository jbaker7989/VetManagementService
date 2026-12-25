# Tasks and acceptance mapping #90

- [x] Read the constitution, the round 9 plan (#90 section, K4) and the issue. Ran clarify, checklist and analyze (see `spec.md` and `plan.md`).
- [x] **Unit** (`test/revert-orphans-unit.test.js`, 3 tests):
  - `referencingVisits` finds exactly the visits that point at the patient (AC1)
  - `removedMedications` lists every entry of a deleted visit, saved or not, and nothing for a revert that keeps the visit (AC2)
  - the refusals have stable codes and 409, and name the only way forward; the action and revision kind names (AC1, AC2)
- [x] **Integration** (`test/revert-orphans-integration.test.js`, 2 scenarios on SQLite and the same 2 on PostgreSQL 16 when `VET_PG_TEST_URL` is set):
  - reverting a patient creation that a visit references is refused with no flags, with `--force`, and with every flag; records, audit events and revisions are unchanged and no safety snapshot is taken; reverting the visit (no medications, no flag) works as before and then the patient creation reverts (AC1, AC3)
  - reverting a visit creation with a saved prescription is refused with `--force` and with `--force-prescription`, a short reason is refused, and nothing changes; with `--remove-prescriptions --reason` the visit is deleted, `visit.revert_prescription_removed` is committed (change target, visit scope, count, caused by `visit.revert`, no reason text), no `prescription.force_removed` is written, and the `visit_revert_prescription` revision keeps the reason and the exact entry; earlier revisions are untouched (AC2, AC3)
- [x] **End-to-end** (`test/revert-orphans-e2e.test.js`, 1 test, in `npm test`): the real `scripts/restore.js` CLI shows `--remove-prescriptions` in its usage, refuses the patient revert with and without `--force`, refuses the visit revert without the flag, with `--force-prescription`, without a reason and with a short reason, accepts the reasoned removal and reports it, audits it, then reverts a visit with no medications and the patient creation (AC1, AC2, AC3).
- [x] Runbook recovery section: the no-cascade decision and the `--remove-prescriptions` procedure (AC1, AC2).
- [x] Required suites, converge and one local commit.

## Failing-first evidence

The tests were written first and run with `lib/revertGuards.js` as a stub that exports the planned names but throws `not implemented`, so the failures are behavioural, not import errors (`evidence/red.log`):

```
node --test test/revert-orphans-unit.test.js test/revert-orphans-integration.test.js test/revert-orphans-e2e.test.js
ℹ tests 7   ℹ pass 0   ℹ fail 6   ℹ skipped 1 (PostgreSQL, no VET_PG_TEST_URL in that run)
✖ #90 e2e: ...                          -> usage text has no --remove-prescriptions --reason "<text>"
✖ #90 integration (SQLite): patient ... -> Missing expected rejection (the bug: the patient revert was not refused)
✖ #90 integration (SQLite): visit ...   -> PrescriptionRetentionError from #53 asks for --force-prescription, not --remove-prescriptions
✖ #90 unit: (all 3)                     -> Error: not implemented
```

An earlier red run failed on a fixture mistake instead (the new patients had no owner name, so the prescription could not be saved); the fixtures were corrected before the recorded run. After the implementation, one e2e count assertion was wrong (the fixture seeds one patient), and was corrected; no product code changed for it.

## Results

- New tests: 7/7 on SQLite plus 2/2 PostgreSQL scenarios.
- `VET_PG_TEST_URL=… npm test -- --test-concurrency=2`: 1099 tests, 1098 passed, 0 failed, 0 skipped, 1 existing TODO.
- `npm run test:eval -- --replay`: 36/36, capture 100%, safety 100%.
- `npm run test:eval -- --suite rx --replay`: 24/24, all metric thresholds passed.
- `test:archive` and `test:docker` are not listed for #90 in the plan and were not run.
