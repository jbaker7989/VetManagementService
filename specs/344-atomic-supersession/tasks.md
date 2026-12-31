# Tasks

- [x] Capture the failing insert reproduction and commit tests before production edits.
- [x] Unit in `test/remediation-344-unit.test.js` (AC1, AC3, AC4, AC7). Check write ordering, failed insert/event boundaries, local notifications, and replay against the recorded proposal content.
- [x] Integration in `test/remediation-344-integration.test.js` (AC1–AC3, AC5, AC7). Run SQLite and PostgreSQL with a second authority. Inject faults before insert, after insert, after audit writes, and after commit. Seed legacy incomplete publication and test an overlapping trigger, an earlier expiry claim, a stale holder, job links, audit debt, and model counts.
- [x] E2E in `test/remediation-344-e2e.test.js` (AC1, AC3, AC6, AC7). Use authenticated close and Re-run, check staff queue during and after faults, compete with a staff decision, and check tenant scope.
- [x] Implement fenced publication, legacy evidence preservation, and post-commit local callbacks.
- [ ] Rerun #344, #341, #256–#258, switch and approval regressions. Run the full suite and record results in converge.
