# Tasks

1. Commit the tests and spec artifacts before implementation. Run `node --test test/remediation-341-{unit,integration,e2e}.test.js` on Node 24 with real SQLite and PostgreSQL. Confirm the first insert-barrier failure reports an extra draft.
2. Unit (AC1–AC4), `test/remediation-341-unit.test.js`: isolate the approval gate and serialized insert. Suspend A after cancellation, then vary current claim, live lease and scoped run. Assert durable proposal/event and recording-callback counts.
3. Integration (AC1–AC3, AC5, AC7), `test/remediation-341-integration.test.js`: suspend worker A at cancellation, insert, creation event, marker, success attempt, and drafted job write. Use B to expire/reclaim, and compare committed proposals, events, attempts and run linkage before and after A resumes. Include a held writer with adoption and a real PostgreSQL serialization failure.
4. E2E (AC1–AC3, AC6, AC7), `test/remediation-341-e2e.test.js`: use staff login, authenticated visit close, independent worker entries and staff queue plus visit runs. Check a staff Re-run remains available and supersedes via the existing flow after fencing.
5. Implement the checks, preserve historical recovery, and rerun the same focused command. Rerun adjacent recovery, attempt, switch, Re-run and turn-lease regressions on both adapter fixtures where available.
6. Review and refactor, repeat the focused and adjacent commands, and record results and unresolved requirements in converge.
