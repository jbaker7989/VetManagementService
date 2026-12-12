# #23: Reject ambiguous duplicate stored identifiers

Issue: https://github.com/jbaker7989/VetManagementService/issues/23

## Defect
On 054faa1, `validateStoredCollection("patients", [{id:"p-0001",name:"Alpha"},{id:"p-0001",name:"Beta"}])` returns `true`
(three-cycle-evidence/cycle1-bug-reproduction.log). `findPatient`/`upsertPatient`/`upsertVisit` match the first row with an
exact `===` ID, so a repeated ID makes lookup and mutation ambiguous, and `/readyz` and `/health` report the data as ready.

## Requirements and acceptance
- AC1 (23-A): Reject duplicate IDs within the patients collection and within the visits collection. Supported legacy rows with
  unique IDs (any non-empty string ID, extra fields, case variants) stay valid. The same ID in patients and in visits is not a conflict.
- AC2 (23-B): The real file-backed store's `checkReady` rejects duplicate input, writes nothing (no snapshot, temp file or
  rewrite), and recovers once the operator repairs the data.
- AC3 (23-C): Through the normal `node server.js` entry point, `/health` and `/readyz` return the generic
  `503 {"status":"unavailable"}` with no record values, `/livez` stays 200, and after repair both return 200.

## Non-goals and boundaries
- Duplicate equality is exact string equality, matching lookup semantics; no normalization of case or whitespace.
- Mutation paths in `lib/store.js` are owned by #15 and are unchanged here; #15's canonical legacy import must call
  `validateStoredCollection` so duplicates are rejected before authority is established (shared contract: "Validate import in full").
- Error messages name the collection and the rule only, never the ID or other stored values.

Normative architecture: docs/product/02-planning-and-alignment/cycle-1-audit-development-plan.md and three-cycle-shared-contract.md.
