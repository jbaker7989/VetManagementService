# #73 Ask Rx stops early with specific codes for a missing or species-less patient

**Issue:** [#73](https://github.com/jbaker7989/VetManagementService/issues/73) · **Round:** 15 · **Priority:** P2 · **Points:** 2 · **Type:** Deterministic
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-15.md`, section "#73 Ask Rx stops early with specific codes". #73 owns `lib/rxAgent.js` (the `consult` early returns and message constants), the Ask Rx route's status mapping in `server.js`, the Ask Rx entry in `lib/httpAudit.js` and the `public/rx.js` message display.

## Story
As the clinic's operator, I want a consultation for a patient that doesn't exist, or that has no species, to stop before any model call, so that we don't pay for two model calls that can only end in "could not be verified".

## Current state (r15/plan, a27606f)
`consult` already stops before logging or opening a session for a missing or species-less patient (the model calls in the issue no longer happen), but both cases return `invalid_species`, so the route answers 422 with the "species not recognized" text, and the browser card shows the generic "could not be verified" 422 text.

## Acceptance criteria
Issue criteria verbatim (I1 to I3), followed by the round plan's traceable criteria (AC1 to AC3). AC*n* refines I*n*.

- **I1** `consult` returns `{ ok: false, code: "not_found" }` before logging a request or opening a session when the patient is missing, and `{ ok: false, code: "species_missing" }` when it has no species.
- **I2** The route maps `not_found` to 404 and `species_missing` to 422 with a clear message.
- **I3** Tests assert that no session is created and no A2A row is written in either case.

- **AC1** `consult` returns:
  - `{ ok: false, code: "not_found" }` before logging a request or opening a session when the patient is missing;
  - `{ ok: false, code: "species_missing" }` when the patient has no species;
  - the existing `invalid_species` for a species that is present but unrecognised.

  Keep the order: the deceased check (#74) and the catalog check stay where they are. A lookup failure stays `agent_failed`.
- **AC2** The route maps `not_found` to 404 and `species_missing` to 422, each with a clear message, and Ask Rx in the browser shows it.
  - Update the route's documented rejections in `lib/httpAudit.js` if the audit contract lists them.
  - The route already checks that the visit and patient exist first, so `not_found` from `consult` mostly protects other callers. Test both paths.
- **AC3** Tests show that, in both cases, no session is created and no agent-to-agent message row is written.

## Test levels (from the plan)
| Level | Assertions |
| --- | --- |
| Unit | `consult` codes for a missing patient, no species, an unrecognised species and a deceased patient, with a session factory that fails the test if it is called (AC1, AC3). |
| Integration | A real store: no `agent_messages` rows and no session for either case; the route's status and message mapping (AC1–AC3). |
| End-to-end | HTTP Ask Rx for a visit whose patient has no species returns 422 with the message, and the browser card shows it (AC2). |

## Clarifications
See `clarify.md`.
