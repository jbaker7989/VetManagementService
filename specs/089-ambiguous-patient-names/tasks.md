# Tasks: #89 Ambiguous patient names

Legend: [x] done. Each test task names the AC it proves (constitution III).

## Spec and red
- [x] T1 `spec.md` (I1 to I3 verbatim, AC1 to AC3 from the round plan, clarifications C1 to C7) and `plan.md` (design, decisions D1 to D5).
- [x] T2 Write the three test files first and run them on unchanged `lib/`. Record the output in `evidence/red.log`: the e2e tests fail on the defect (the chat tool returns the first "Max"; the upload row plans an update of an arbitrary patient), and the unit and integration files cannot load because `findPatients`, `MAX_PATIENT_MATCHES` and `AmbiguousPatientError` do not exist.
- [x] T3 Behavioural reproduction on unchanged `lib/` (`evidence/reproduce.mjs`, output in `red.log`): `findPatient`, `findVersion`, the model view and `planIntake` all pick `p-0001` of three "Max" patients.

## Implementation
- [x] T4 `lib/patientLookup.js`: `MAX_PATIENT_MATCHES = 10`, `AmbiguousPatientError` (shared by the store and intake without a circular import).
- [x] T5 `lib/store.js`: `findPatients`; `findPatient` and the `findVersion` name path refuse ambiguity in one read (AC1, AC2.b).
- [x] T6 `lib/modelViews.js`: `patientCandidate`, `findPatientForModel` ambiguous view, `patientViewIds` (AC1.a).
- [x] T7 `lib/tools.js`: `find_patient` description and disclosure ids (AC1.a).
- [x] T8 `lib/intake.js`: `ambiguousMatch`, `matchFor`; `planIntake` and confirm's re-plan reject ambiguous rows (AC2, C5).
- [x] T9 `agent-home/brain/brain.md`: ask staff which patient is meant; never pick one (AC1.b).

## Tests (the three levels)
- [x] T10 **Unit** `test/ambiguous-patient-names-unit.test.js`:
  - `#89 unit AC1/AC3.a: two Max patients give an ambiguous, redacted candidate list` (AC1.a, AC3.a)
  - `#89 unit AC3.d: the same name and the same owner is ambiguous too` (AC3.d, C6)
  - `#89 unit AC3.c: a single match is the redacted record, as before; no match is null` (AC3.c)
  - `#89 unit AC1: findPatients returns every match up to MAX_PATIENT_MATCHES` (AC1 cap)
  - `#89 unit AC2/AC3.b: planIntake rejects an ambiguous row with a clear reason; id rows and single matches are unaffected` (AC2, AC2.a, AC3.b, C2)
  - `#89 unit C3: at the cap, the reason says 'at least'` (AC1 cap, AC2)
- [x] T11 **Integration** `test/ambiguous-patient-names-integration.test.js`, on SQLite and on PostgreSQL 16 (`VET_PG_TEST_URL`):
  - `AC1/AC3.a/AC3.c: find_patient returns ambiguous candidates for two Max patients; one match is the record` (the real chat tool)
  - `AC3.d/AC2.b: same name and owner is ambiguous; findPatient and findVersion refuse instead of picking`
  - `AC2/AC3.b: planIntake rejects the ambiguous row; id rows and a single match still plan and commit`
  - `C5: a new row that becomes ambiguous between preview and confirm is rejected at confirm; nothing saved` (AC2.b through the confirm path)
- [x] T12 **End-to-end** `test/ambiguous-patient-names-e2e.test.js`, real `createApp` over HTTP:
  - `#89 e2e AC2/AC3.b/AC3.d: an upload row matching two Max patients of one owner is refused with the reason; nothing is proposed or saved` (`POST /api/upload`)
  - `#89 e2e AC2.a/AC3.c: a row naming the other owner updates its single match, and an id row is unaffected` (`POST /api/upload` and `/api/upload/confirm`)
  - `#89 e2e AC1/AC3.a: an HTTP chat turn's find_patient gets redacted candidates for two Max patients, and every candidate is audited` (`POST /api/chat`, durable `tool_result` scope)
- [x] T13 Mutation check: with `findVersion`'s name path reverted to `.find`, two integration tests fail (`red.log`).

## Green and gates
- [x] T14 Targeted tests, neighbouring suites, full `npm test` without and with PostgreSQL, both eval replays, digests, `git diff --check` (`evidence/green.log`, `converge.md`).
- [x] T15 Follow-up: **End-to-end (MCP)** `test/ambiguous-patient-names-mcp-e2e.test.js` → `#89 MCP e2e AC1/AC3.a/AC3.d: an ambiguous MCP find_patient returns redacted candidates and records every candidate id as disclosed`. Written red first (red.log), then `agent-home/mcp/server.js` passes `patientViewIds` and its description explains the ambiguous result.
