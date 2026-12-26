# #73 Plan

## Change
1. **`lib/rxAgent.js`** — two exported message constants and two early returns in `consult`, after the existing lookup:
   - `RX_PATIENT_NOT_FOUND` = "This patient could not be found, so no prescription recommendation was requested."
   - `SPECIES_MISSING` = "The patient has no species recorded. Add the patient's species, then ask Rx again."
   - `!patient` → `{ ok: false, code: "not_found", message: RX_PATIENT_NOT_FOUND, catalog }`.
   - species `null`/absent, or a string that is empty after `trim()` → `{ ok: false, code: "species_missing", message: SPECIES_MISSING, catalog }`.
   - Anything else that `canonicalSpecies` can't resolve stays `invalid_species`.
2. **`server.js`, Ask Rx route result mapping** — `species_missing` joins the 422 group (`not_found` was already 404). The three patient-record refusals return `{ catalog, error, code }` with their own text and an upper-case code (`PATIENT_NOT_FOUND`, `SPECIES_MISSING`, `INVALID_SPECIES`), looked up through a `Map` so no other code can match. The generic 404 "Visit not found" text, now unreachable, is removed.
3. **`public/rx.js`** — `failureMessage` shows the server's text for those three codes, as it does for `PATIENT_DECEASED` and `PROVIDER_UNAVAILABLE`. An ordinary 422 (no code) keeps "could not be verified — verify manually".

## Order inside `consult` (unchanged except for the two new steps)
veterinarian check → catalog age (expired stops before lookup) → patient lookup (a throw is `agent_failed`) → **`not_found`** → deceased (#74) → **`species_missing`** → `invalid_species` → log request → session.

## Decisions
- **D1 — empty or whitespace species is missing.** `""`, `"   "`, `"\t\n"`, `null` and an absent field all return `species_missing`. Reason: nothing usable is recorded, and the fix for staff is to add the species. A value that is present but not resolvable (`"dragon"`, `"dog/cat"`, `"Pit bull"`, `42`, `["dog"]`) is `invalid_species`. The real store can only hold absent or `null` (see `clarify.md` Q2); the other forms are tested through the unit test and a store wrapper.
- **D2 — response codes.** The consult codes stay lower-case internal codes; the HTTP body uses upper-case codes in the existing style (`PATIENT_DECEASED`, `PROVIDER_UNAVAILABLE`). `INVALID_SPECIES` also gets a code so the browser card stops showing "could not be verified" for an unrecognised species, a small pre-existing gap in the same line of the mapping.
- **D3 — `lib/httpAudit.js` unchanged.** Its `rejections` list is for pre-consultation `rejectRequest` outcomes. The consult-result statuses (404, 422) are recorded as `rx_consultation_result` with `metadata.status`; `not_found:404` is already listed for the route's own pre-check.
- **D4 — audit and run outcome unchanged.** The result event stays `outcome: "failure"` with `metadata.status`, and the workflow run ends with `reason: "agent_error"` for both new codes. No new audit reason was added, because the closed vocabularies live in `lib/auditEvents.js` and `lib/workflowAudit.js`, which this story doesn't own.
- **D5 — route pre-check kept.** The route's own visit/patient check still answers 404 "Visit or patient not found" before any audit of a turn; `consult`'s `not_found` covers a patient that disappears between that check and the agent's lookup, and other callers.

## Tests (TDD: written first, red recorded in `evidence/red.log`)
- Unit: `test/rx-missing-patient-unit.test.js` — fake store, session factory that calls `assert.fail`.
- Integration: `test/rx-missing-patient-integration.test.js` — real SQLite store, real Rx agent, real Ask Rx route with OIDC sign-in.
- End-to-end: `test/rx-missing-patient-e2e.test.js` — sign-in, #49 enablement with a recorded Rx report, HTTP Ask Rx; and `test/browser/rx-missing-patient.browser.test.js` — the real `public/app.js` and `public/rx.js` in headless Chrome (`QA_CHROME`, run with `npm run test:browser`).

## Rx behaviour digest
`lib/rxAgent.js` is hashed by `lib/rx/behavior.js`, so the Rx digest changes; the clinical digest does not. Before and after values are in `evidence/digest-*.log` and `converge.md`. A new live Rx report is needed before re-enabling Ask Rx (one report after round 15 covers rounds 14 and 15).
