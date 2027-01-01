# Tasks

- [x] Reproduce the timeout contract regression before editing the workflow.
- [x] Unit, AC1. Assert the CI test job has a finite 30-minute budget in `test/workflows.test.js`.
- [x] Integration, AC1–AC3. Check the actual workflow file for PostgreSQL 16, TLS setup, both bounded commands in order, and mandatory step outcomes in `test/workflows.test.js`.
- [x] End-to-end, AC2–AC3. Run both configured shell commands with controlled children and assert success, assertion-failure exit status, and a distinct deadline exit status and diagnostic in `test/workflows.test.js`.
- [x] Update the CI test job and verify GitHub Actions syntax.
- [x] Run and time the full PostgreSQL 16 storage guard and previous-release compatibility sequence, and account for skips.
- [ ] Verify the hosted workflow on this fix PR’s final head.
- [ ] Verify AC3 and AC4 on a fresh PR #357 head that includes the #360 workflow.
