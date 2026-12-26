# #89 Find-by-name must not return an arbitrary patient when several share the name

**Issue:** [#89](https://github.com/jbaker7989/VetManagementService/issues/89) · **Round:** 14 · **Priority:** P2 · **Points:** 2
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-14.md`, section "#89 Ambiguous patient names".
**Branch:** `r14/89-ambiguous-patient-names` (from `r14/plan`).

## Story
As clinic staff, I want a lookup by pet name to tell me when several patients share that name, so that the assistant and the bulk upload never read, or propose changes to, the wrong animal.

## Problem (from the issue)
`store.findPatient({ name })` returns `patients.find(...)`: an arbitrary one of several "Max" patients. The agent's `find_patient` tool and `planIntake` rely on it. Even with `ownerName`, two pets of the same name and owner are indistinguishable. The name branch of `findVersion` (#151) has the same rule, so the upload confirm path could also bind to an arbitrary record.

## Acceptance criteria
Issue criteria verbatim (I1 to I3), then the round plan's traceable criteria (AC1 to AC3). AC*n* refines I*n*.

- **I1** Add `findPatients({ name, ownerName })`, which returns every match, capped. `find_patient` returns `{ ambiguous: true, candidates: [{ id, species, breed, ownerFirstName }] }` when there's more than one, and `brain.md` tells the agent to ask staff which one is meant.
- **I2** `planIntake` rejects ambiguous rows ("matches 2 existing patients; add id").
- **I3** Tests: two "Max" patients give an ambiguous result, and the upload row is rejected with a clear reason.

- **AC1** Add `findPatients({ name, ownerName })`, which returns every match, capped. Put the cap in a named constant and test it.
  - **AC1.a** `find_patient` returns `{ ambiguous: true, candidates: [{ id, species, breed, ownerFirstName }] }` when more than one patient matches. Candidates are redacted like other model views: no owner surname, phone, email or address.
  - **AC1.b** `agent-home/brain/brain.md` tells the agent to ask staff which patient is meant, and never to pick one.
- **AC2** `planIntake` rejects ambiguous rows with a clear reason, for example "matches 2 existing patients; add id".
  - **AC2.a** Rows with an explicit `id` are unaffected.
  - **AC2.b** `findVersion`'s name branch must not silently pick one either: return an ambiguity signal, or refuse, so the approval path can't overwrite the wrong record.
- **AC3** Testing:
  - **AC3.a** two "Max" patients give an ambiguous result;
  - **AC3.b** the upload row is rejected with a clear reason;
  - **AC3.c** a single match still works;
  - **AC3.d** the same name and the same owner give an ambiguous result too.

## Clarifications (recorded decisions)
- **C1 Matching rule is unchanged.** `patientMatches` stays the rule (pet name case-insensitive; owner name case-insensitive when given). "Several match" means several records satisfy that rule. Whitespace is not normalised by the store; upload rows are already whitespace-collapsed and trimmed by `sanitize`, so " max " in a file matches "Max".
- **C2 Which intake rows can be ambiguous.** `planIntake` matches a row to an existing patient only by `id`, or by pet name **and** owner name (unchanged since #88). A row without an owner name is always a create, as before, so only a name-plus-owner row can be ambiguous (two pets with the same name and the same owner). Changing name-only rows into lookups would turn creates into updates, which this bug does not ask for. The end-to-end test therefore seeds two "Max" patients of the same owner, and a third "Max" of another owner to prove a row naming that owner still updates the single match.
- **C3 Cap.** `MAX_PATIENT_MATCHES = 10` (exported from `lib/store.js`). `findPatients` returns at most that many, in store order. Ten is enough for staff to recognise the animal from species, breed and owner first name, and keeps the model view small. When the cap is reached the intake reason says "matches at least 10 existing patients; add id", which stays true whatever the real count is.
- **C4 Single-record lookups refuse ambiguity.** `findPatient({ name })` and `findVersion("patients", { name })` throw `AmbiguousPatientError` (`code: "PATIENT_AMBIGUOUS"`, status 409, `count`, a fixed message that names no patient) when more than one record matches, instead of picking one. Zero matches still give `null`, one match the record. `findVersion` decides inside its one read transaction.
- **C5 Upload confirm.** A row planned as an update is bound to the previewed record's id, so confirm checks that record (staff saw its diff) and a later same-name patient cannot redirect it. A row planned as a create is looked up again by name and owner at confirm (`findVersion`); if two or more matching patients now exist, confirm rejects the row with the same reason and saves nothing for it.
- **C6 Model view.** The ambiguous result carries only `id`, `species`, `breed` and `ownerFirstName` per candidate (`breed` omitted when the record has none, as JSON drops `undefined`). No pet name is repeated (the caller supplied it), and no other record field.
- **C7 Disclosure audit.** The chat tool records every candidate id as disclosed. The MCP server (`agent-home/mcp/server.js`) is outside #89's file ownership; its `idsOf` reads `patient.id`, which an ambiguous result does not have, so it records no ids for that read. Reported as a finding; `patientViewIds` is exported from `lib/modelViews.js` so the fix is a one-line change.

## Out of scope
- How upload rows without an owner name are matched (C2).
- `agent-home/mcp/server.js` (C7) and `scripts/smoke-prescription.js` (unique synthetic name; unaffected).
