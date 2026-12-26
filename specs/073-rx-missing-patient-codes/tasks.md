# #73 Tasks

- [x] **T1** Read the constitution, `AGENTS.md`, the round 15 plan (#73 and "Workflow and handoff") and live issue #73.
- [x] **T2** Record the Rx and clinical replays and behaviour digests before any change (`evidence/rx-replay-before.log`, `evidence/clinical-replay-before.log`, `evidence/digest-before.log`).
- [x] **T3** Write `spec.md` (I1–I3 verbatim, AC1–AC3), `clarify.md` and `plan.md` (decisions D1–D5).
- [x] **T4 (unit, AC1/AC3)** `test/rx-missing-patient-unit.test.js`: missing patient → `not_found`; absent/null/""/whitespace species → `species_missing`; unrecognised species → `invalid_species`; deceased, expired catalog and lookup-failure order; distinct fixed messages; UI `failureMessage` for the three codes. Session factory calls `assert.fail`.
- [x] **T5 (integration, AC1–AC3)** `test/rx-missing-patient-integration.test.js`: real store with no `agent_messages` rows and no session for each case; route mapping 422 `SPECIES_MISSING`, 422 `INVALID_SPECIES`, the route's own 404 pre-check, and consult's 404 `PATIENT_NOT_FOUND`.
- [x] **T6 (end-to-end, AC2/AC3)** `test/rx-missing-patient-e2e.test.js`: signed-in veterinarian, enabled gate, HTTP Ask Rx for a species-less patient → 422 with the message, no model call, no new A2A row; after recording the species, 200.
- [x] **T7 (end-to-end browser, AC2)** `test/browser/rx-missing-patient.browser.test.js`: the Ask Rx card shows the 422 species-missing and 404 patient-not-found text.
- [x] **T8** Run T4–T7 red against the unchanged code (`evidence/red.log`).
- [x] **T9** Implement: `lib/rxAgent.js` constants and early returns; `server.js` mapping and response codes; `public/rx.js` message display.
- [x] **T10** Run T4–T7 green plus the neighbouring Rx, Ask Rx, browser and HTTP audit suites (`evidence/green.log`).
- [x] **T11** Full `npm test` without PostgreSQL, and twice with a throwaway PostgreSQL 16 (once under CPU load) (`evidence/full-suite.log`).
- [x] **T12** Rx and clinical replays and digests after the change (`evidence/*-after.log`).
- [x] **T13** `git diff --check`; write `converge.md`; commit on `r15/73-rx-missing-patient-codes`.
- [x] **T14 (follow-up)** Test first: "#73 integration: the workflow run for a species_missing or not_found refusal ends with that reason, not agent_error" and "#73 unit: species_missing and not_found are closed audit reasons; neighbouring free text is still refused" (red `evidence/red-run-reason.log`). Add `species_missing` to `METADATA_REASONS`, end the run with the refusal's code in `server.js` (green `evidence/green-run-reason.log`).
- [x] **T15 (follow-up 2)** Test first: extend the run-end integration test and the vocabulary unit test to `invalid_species` (red `evidence/red-invalid-species-reason.log`). Add `invalid_species` to `METADATA_REASONS` and end the run with it (green `evidence/green-invalid-species-reason.log`).

## AC-to-test map
| AC | Unit | Integration | End-to-end |
| --- | --- | --- | --- |
| AC1 | T4 (all six tests) | T5 "consult over a real store" | — |
| AC2 | T4 "(UI) … shows the server's species and patient messages" | T5 route tests (422 species_missing, 422 invalid_species, route 404, consult 404) | T6, T7 |
| AC3 | T4 missing-patient and no-species tests | T5 all tests (no session, no `agent_messages` rows) | T6 |
