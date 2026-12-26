# Tasks: HA-01 ADR (#177)

- [x] T1 Read the constitution, plan (§ #177, K1–K3), issue #177 and the gap analysis finding 1.
- [x] T2 Branch `r10/177-ha01-adr` from `origin/main` (650b194).
- [x] T3 Write `test/docs-ha-adr.test.js` first: unit (helpers, AC1–AC4), integration (AC5, AC6), e2e (AC7).
- [x] T4 Apply the product owner's 2026-12-25 target change (coordinator message) to the test before implementing.
- [x] T5 Run it: 1 pass (helpers), 8 fail for the expected reasons; saved to `evidence/red.log`.
- [x] T6 Write the ADR (AC1–AC4, AC7).
- [x] T7 Replace the runbook constraint (AC5).
- [x] T8 Update the gap analysis HA-01 row and hygiene list, checked against the issues on 2026-12-25 (AC6).
- [x] T9 Green: the new test, `npm test` with PostgreSQL 16, both eval replays; `evidence/green.log`.
- [x] T10 Converge: `converge.md`.
- [x] T11 Round 2 (coordinator task, plan 8c4abe6): extend the test first for the decided targets, the AI-failover
  gap and proposed story, and the new "Model provider down" row; 7 pass, 6 fail; saved to `evidence/red-2.log`.
- [x] T12 Update the ADR (Status, model-provider row, Targets, Today's deployment, Proposed story, HA-07 mapping,
  Consequences, Alternatives); 13/13.
- [x] T13 Green again: `npm test` with PostgreSQL 16 and both eval replays; `evidence/green.log`; converge updated.
- [x] T14 Round 3: #214 filed. Test first (`evidence/red-3.log`: 11 pass, 2 fail), then the ADR links #214 as filed
  and the story mapping has a HA-10 row; docs test 13/13 and `npm test` with PostgreSQL 16 re-run.
