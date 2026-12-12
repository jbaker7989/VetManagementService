# SEC-002 analysis

- The defect is at the store readiness boundary: checking only the outer array lets `[null]` pass while readers fail later.
- Readiness already uses `listPatients()`/`listVisits()` and handles failures with a generic `503`; putting validation in `checkReady()` avoids duplicate HTTP logic and preserves the API boundary.
- `summarizePatient`, `findPatient`, assignment, and visit upsert consume persisted fields. Validate core row IDs, owner-name types when present, nested visit collection shapes, and cost amounts used in arithmetic. Keep fields optional where current legacy fixtures omit them.
- No migration or auto-repair is needed. The validator is read-only and works with the current file lock.
- Container readiness tests use a mounted temporary fixture and repair it in place, exercising the volume the production probe sees.
