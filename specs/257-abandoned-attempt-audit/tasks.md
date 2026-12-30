# #257 Tasks

- [x] T01 — AC1–AC3. Run clarify, checklist, and analyze against the issue, Round 2 plan, and constitution.
- [x] T02 — AC1–AC3. Add the issue-tagged unit case in `test/ma15-durable-triggers.test.js` for two expired recovery claims, stable identity, and bounded release.
- [x] T03 — AC1–AC3. Add real SQLite and PostgreSQL cases in `test/ma15-recovery.test.js` for overlapping recovery, a stale holder, pre-write and post-commit failures, unrelated progress, an unrelated audit conflict, an expired freshness window, and the exhausted attempt.
- [x] T04 — AC1–AC3. Add a case in `test/ma15-durable-triggers-e2e.test.js` that closes a visit through HTTP, runs the scheduled worker across a sustained audit fault, and checks the durable event order and proposal identity.
- [x] T05 — AC1–AC3. Commit the tests, record red evidence, and fix the confirmed gaps. [Red](evidence/red.log) · [Green](evidence/green.log) · [Focused regressions](evidence/refactor.log)
- [x] T06 — AC1–AC3. Run converge and record the final acceptance criteria mapping, tested SHA, and pending round checks. [Converge report](converge.md)
