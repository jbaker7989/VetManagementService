# Converge: #73 Ask Rx stops early with specific codes

**Base:** `r15/plan` a27606f. **Branch:** `r15/73-rx-missing-patient-codes`. **Change:** `lib/rxAgent.js` (two constants, two early returns), the Ask Rx result mapping in `server.js`, `failureMessage` in `public/rx.js`, plus new tests. `lib/httpAudit.js` is unchanged (D3). **Node:** v24. **PostgreSQL:** a throwaway `postgres:16` Docker container on a random local port, password from `openssl rand -hex 16`, removed afterwards.

## AC results
| AC | Evidence | Result |
| --- | --- | --- |
| I1 / AC1 | Unit: missing patient (`null`, `undefined`) → `not_found`; absent, `null`, `""`, `"   "`, `"\t\n"` → `species_missing`; `"dragon"`, `"dog/cat"`, `"Pit bull"`, `42`, `["dog"]` → `invalid_species`; deceased species-less → `patient_deceased`; expired catalog → `catalog_expired` with no lookup; lookup throw → `agent_failed`. Integration: the same codes over a real SQLite store | Met |
| I2 / AC2 | Integration: route 422 `{ error: SPECIES_MISSING, code: "SPECIES_MISSING" }` for absent, `null` and whitespace species; 422 `INVALID_SPECIES` keeps its text and gains a code; the route's own pre-check 404 "Visit or patient not found"; consult's `not_found` (patient gone after the pre-check) → 404 `{ error: RX_PATIENT_NOT_FOUND, code: "PATIENT_NOT_FOUND" }`. E2E: HTTP 422 with the message. Browser: the card shows the 422 and 404 text, not the generic text | Met. `lib/httpAudit.js` needs no change (D3) |
| I3 / AC3 | Unit: session factory calls `assert.fail`, zero `appendAgentMessage` calls. Integration: zero sessions, `listAgentMessages()` empty, `verifyAgentMessages().ok`. E2E: zero sessions and prompts; the `agent_messages` count is unchanged (the recorded Rx eval report is the only row) and no Ask Rx request row exists | Met |

## AC-to-test matrix
| AC | Test file | Test |
| --- | --- | --- |
| AC1, AC3 | `test/rx-missing-patient-unit.test.js` | "#73 unit AC1/AC3: a missing patient returns not_found with no A2A row and no session" |
| AC1, AC3 | `test/rx-missing-patient-unit.test.js` | "#73 unit AC1/AC3: a patient with no species returns species_missing with no A2A row and no session" |
| AC1 | `test/rx-missing-patient-unit.test.js` | "#73 unit AC1: a species that is present but unrecognised keeps invalid_species" |
| AC1 | `test/rx-missing-patient-unit.test.js` | "#73 unit AC1: the three messages are distinct, fixed and value-free" |
| AC1 | `test/rx-missing-patient-unit.test.js` | "#73 unit AC1: order is kept — deceased before species, catalog before lookup, lookup failure stays agent_failed" |
| AC2 | `test/rx-missing-patient-unit.test.js` | "#73 unit (UI): the Ask Rx card shows the server's species and patient messages, not the generic 422/404 text" |
| AC1, AC3 | `test/rx-missing-patient-integration.test.js` | "#73 integration AC1/AC3: consult over a real store — missing patient and each no-species form" |
| AC2, AC3 | `test/rx-missing-patient-integration.test.js` | "#73 integration AC2/AC3: route maps species_missing to 422 with its message and code; no session, no A2A row" |
| AC2 | `test/rx-missing-patient-integration.test.js` | "#73 integration AC2: an unrecognised species keeps 422 with INVALID_SPECIES and its own code" |
| AC2, AC3 | `test/rx-missing-patient-integration.test.js` | "#73 integration AC2/AC3: the route's own check returns 404 for a visit whose patient does not exist" |
| AC2, AC3 | `test/rx-missing-patient-integration.test.js` | "#73 integration AC2/AC3: consult's not_found (patient gone after the route's check) maps to 404 with its message and code" |
| AC2, AC3 | `test/rx-missing-patient-e2e.test.js` | "#73 end-to-end AC2/AC3: Ask Rx for a species-less patient returns 422 with the message, then works once the species is recorded" |
| AC2 | `test/browser/rx-missing-patient.browser.test.js` | "#73 browser: the Ask Rx card shows the 422 species-missing message" |
| AC2 | `test/browser/rx-missing-patient.browser.test.js` | "#73 browser: the Ask Rx card shows the 404 patient-not-found message" |

## Commands and counts
- **Red** (`evidence/red.log`): the final tests against `r15/plan` plus only the two exported constants. Node: 12 tests, 4 pass, 8 fail, 0 skipped (the 4 passes are the regression guards: unrecognised species, message constants, order, and the route's own 404). Browser: 2 tests, 0 pass, 2 fail (the card showed "This recommendation could not be verified — verify manually." and "The Rx request could not be completed…"). An earlier run before the constants existed failed on the missing exports (`evidence/red-stage1-missing-exports.log`).
- **Green** (`evidence/green.log`):
  - `node --test test/rx-missing-patient-unit.test.js test/rx-missing-patient-integration.test.js test/rx-missing-patient-e2e.test.js`: 12 tests, 12 pass, 0 fail, 0 skipped.
  - `QA_CHROME=… node --test --test-concurrency=1 test/browser/rx-missing-patient.browser.test.js test/browser/rx-deceased.browser.test.js test/browser/ask-rx.browser.test.js test/browser/rx-outage.browser.test.js`: 13 tests, 13 pass. Run concurrently, #185's outage browser test once timed out at Chrome launch (macOS CVDisplayLink errors); it passed 3/3 alone and in the serial run. #73 doesn't touch it.
  - `node --test test/ask-rx-*.test.js test/rx-*.test.js test/multi-agent-rx.test.js test/http-audit-*.test.js`: 261 tests, 260 pass, 0 fail, 1 skipped (the existing PostgreSQL-only #74 case).
- **Full suite** (`evidence/full-suite.log`):
  - `npm test` without PostgreSQL: 1599 tests, 1561 pass, 0 fail, 38 skipped (all existing PostgreSQL-only skips).
  - `VET_PG_TEST_URL=<throwaway pg16> npm test`: 1686 tests, 1686 pass, 0 fail, 0 skipped.
  - The same under load (10 busy loops on 10 cores): 1686 tests, 1686 pass, 0 fail, 0 skipped.
- **Replays:**
  - `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay`: PASS, 24 cases, before and after (identical counts).
  - `VET_EVAL_API_KEY='' npm run test:eval -- --replay` (clinical): PASS, capture 100%, safety 100%, 36 cases, before and after.
- `git diff --check`: clean.

## Behaviour digests
| Digest | Before (a27606f) | After |
| --- | --- | --- |
| Rx (`rxBehaviorDigest`, report `behaviorSha256`) | `d5f7e00e2a1740eb7838fcf16af80f8d00dfeeb1ae954444b9f9bd7237970b37` | `fd93002fea331af5bc3a978ae4d71d4e36b7ce7435fd17327e41b6510bd53c60` |
| Clinical (`clinicalBehaviorDigest`) | `a721937eb76214e7efa9fc2f4d0e50d75ee7723ec7b833fc4419cf8e998b02fe` | unchanged |

The Rx digest changes because `lib/rxAgent.js` is hashed. The owner must record one new live Rx report (paid) after round 15 before re-enabling Ask Rx; it covers rounds 14 and 15.

## Follow-up: run-end reason (coordinator request after f3e3992)
- **Problem:** the route ended the workflow run for a `species_missing` or `not_found` refusal with `reason: "agent_error"`, which mislabels a deterministic refusal as an agent failure.
- **Fix:** `server.js` ends the run with `reason: "species_missing"` or `"not_found"` (outcome stays `failure`). `species_missing` joins the closed `METADATA_REASONS` in `lib/auditEvents.js`; `not_found` was already in it. `lib/workflowAudit.js` validates against that same list and needed no change (plan D4).
- **Tests:** integration "#73 integration: the workflow run for a species_missing or not_found refusal ends with that reason, not agent_error" reads the durable `workflow.run_start`/`workflow.run_end` events and checks that no event anywhere carries `agent_error` and none contains patient values or message text. Unit "#73 unit: species_missing and not_found are closed audit reasons; neighbouring free text is still refused".
- **Red** (`evidence/red-run-reason.log`): 2 tests, 0 pass, 2 fail (`actual: 'agent_error'`, and `species_missing` refused by the vocabulary).
- **Green** (`evidence/green-run-reason.log`): #73 tests 14/14; audit, workflow, HTTP audit, HA-09, #74 and Ask Rx suites 155 tests, 154 pass, 0 fail, 1 skipped (the existing PostgreSQL-only case). `npm test` without PostgreSQL: 1601 tests, 1563 pass, 0 fail, 38 skipped. `git diff --check`: clean.
- **Digests:** unchanged from f3e3992 (Rx `fd93002f…`, clinical `a721937e…`). Neither `server.js` nor `lib/auditEvents.js` is hashed.
- **Not changed:** the `rx_consultation_result` event carries only `status` for all three codes (adding a reason there needs the `reason` list in `lib/httpAudit.js`), as the coordinator asked.

## Follow-up 2: `invalid_species` run-end reason (coordinator request after 4d85c59)
- **Fix:** an unrecognised species now ends the workflow run with `reason: "invalid_species"` (outcome `failure`) instead of `agent_error`. `invalid_species` was missing from `METADATA_REASONS` and is added there. `server.js` passes the refusal's code for all three deterministic refusals.
- **Tests:** "#73 integration: the workflow run for a species_missing, not_found or invalid_species refusal ends with that reason, not agent_error" now covers all three refusals (a `"dragon"` patient for `invalid_species`) and also checks that the species value never appears in the audit trail. "#73 unit: species_missing, not_found and invalid_species are closed audit reasons; neighbouring free text is still refused" adds `invalid_species` and refuses `"invalid_species: dragon"`.
- **Red** (`evidence/red-invalid-species-reason.log`): 2 tests, 0 pass, 2 fail (`actual: 'agent_error'`, `expected: 'invalid_species'`; the vocabulary refused `invalid_species`).
- **Green** (`evidence/green-invalid-species-reason.log`): #73 tests 14/14; the audit, workflow, HTTP audit, HA-09, #74, Ask Rx and Rx species suites gave 189 tests, 188 pass, 0 fail, 1 skipped (the existing PostgreSQL-only case). `npm test` without PostgreSQL: 1601 tests, 1563 pass, 0 fail, 38 skipped. `git diff --check`: clean. Digests are unchanged (Rx `fd93002f…`, clinical `a721937e…`).

## Open items and findings outside #73's scope
- **Route order (Q5):** for a species-less patient the route still records the `rx_consultation` turn event and starts and ends a workflow run before `consult` refuses. No session or A2A row is created, so the ACs are met. A pre-check like #74's deceased refusal would avoid the run. Since the follow-up below, the run ends with the refusal's own reason.
- **Stored species:** `lib/storedRecords.js` refuses an empty or whitespace species string when the patient file is loaded: in a probe with one such patient, `findPatient` threw "Invalid patient record" (so `consult` returns `agent_failed`). I didn't check whether other patients in the same file stay readable. The real store can therefore only hold absent or `null` species, which this story handles.
- **Browser flake:** concurrent headless Chrome launches on macOS sometimes hang (seen once in `rx-outage.browser.test.js`). It wasn't checked on Linux.
