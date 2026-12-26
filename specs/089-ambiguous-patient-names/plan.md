# Plan: #89 Ambiguous patient names

## Design
### Store (`lib/store.js`)
- `export const MAX_PATIENT_MATCHES = 10`.
- `export class AmbiguousPatientError extends Error`: `code = "PATIENT_AMBIGUOUS"`, `status = 409`, `expose = true`, `count`. Message: "Several patients match that name; use the patient id". Names no patient, so it is safe in any public error path.
- `findPatients({ name, ownerName })`: every record satisfying `patientMatches`, in store order, at most `MAX_PATIENT_MATCHES`. No name gives `[]`.
- Shared helper `matchPatients(records, query, limit)`. `findPatient` and `findVersion` ask it for up to 2 matches: 0 → `null`, 1 → the record, 2 → throw `AmbiguousPatientError` with the count from a capped `findPatients`-style scan. `findVersion` does this in its one read transaction, so the record and its revision sequence still come from one read (#151).

### Model view (`lib/modelViews.js`)
- `patientCandidate(p)` → `{ id, species, breed, ownerFirstName }` (owner first name only, same rule as `summarizePatient`).
- `findPatientForModel(store, query)`: by id, unchanged. By name, it uses `store.findPatients` when the store has it: more than one → `{ ambiguous: true, candidates }`; one → `redactPatient(match)`; none → `null`. A store without `findPatients` (test doubles) keeps the old `findPatient` path.
- `patientViewIds(view)`: the ids a view discloses (candidate ids, the record's id, or none).

### Tool (`lib/tools.js`)
- `find_patient` description says an ambiguous result lists candidates and that the agent must ask staff which one and look it up by id.
- Its `idsOf` uses `patientViewIds`, so every candidate id is recorded as disclosed. The rx context is always scoped by id, so it never sees an ambiguous result.

### Intake (`lib/intake.js`)
- `AMBIGUOUS_MATCH(count, capped)` → "matches N existing patients; add id" ("at least N" when the cap is reached).
- `existingFor` becomes `matchFor(store, record)` → `{ existing }` or `{ ambiguous: count }`. It uses `findPatients` when present, and falls back to `findPatient` for doubles.
- `planIntake` rejects an ambiguous row with that reason (no `patientId`, no diff, since no single record is meant).
- `commitRow`: `versionFor` calls `findVersion`, which now throws `AmbiguousPatientError`. The row is rejected with the same reason (C5).

### Agent instructions (`agent-home/brain/brain.md`)
- Intake step 2 and the privacy section: on `ambiguous: true`, list the candidates (species, breed, owner first name) for staff, ask which patient is meant, then use `find_patient` by `id`. Never choose one, and never propose a change until staff have said which.

## Decisions
- **D1 Throw rather than return a signal from the single-record lookups.** A `null` would read as "not found" and turn an update into a create. A different return shape would be ignored by callers that expect a record. Throwing makes every remaining caller fail closed (AC2.b).
- **D2 Cap 10** (C3), named, exported and tested at the boundary (cap + 2 seeded patients returns exactly the cap).
- **D3 Name-only upload rows stay creates** (C2).
- **D4 Fallback for doubles.** Many tests inject a `findPatient`-only store; `findPatientForModel` and `planIntake` keep working with them so no unrelated test changes.
- **D5 MCP disclosure ids** are reported, not changed (C7).

## Test plan
See `tasks.md`. Unit: `test/ambiguous-patient-names-unit.test.js`. Integration: `test/ambiguous-patient-names-integration.test.js` (SQLite always, PostgreSQL 16 when `VET_PG_TEST_URL` is set). End-to-end: `test/ambiguous-patient-names-e2e.test.js` (HTTP upload preview and confirm, HTTP chat turn driving the real `find_patient` tool).
