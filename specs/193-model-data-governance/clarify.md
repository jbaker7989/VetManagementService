# Clarifications for #193

| Path | Current model input |
| --- | --- |
| Clinic chat | `server.js` passes staff text and an optional recovery note to `lib/agentSession.js`. The in-memory session uses registered clinic instructions and the five chat tools. `lib/tools.js` returns full visits from list and approved writes. `lib/modelViews.js` retains owner first names in lists and ambiguous matches and full names in single records. |
| Intake | `lib/intake.js` wraps free-text uploads for pet and owner detail extraction. Intake only has the two proposal tools and uses the same approval-result paths as chat. Structured CSV and JSON bypass the model. |
| Ask Rx | `lib/rxAgent.js` supplies patient and visit IDs, canonical species and the staff question. The initiating veterinarian’s staff ID was embedded in the prompt before this change. Validation can send a follow-up prompt. Scoped read tools use `clinicalPatient` and `clinicalVisit`, plus two public FDA catalog tools. |
| Specialists | `lib/agents/jobs.js` supplies the request envelope and retry feedback. `lib/agents/specialists.js` projects services, billed item labels and fee descriptions for bill drafting, clinical text for summaries and triage, and owner first name for dated reminders. `lib/agents/specialistSession.js` supplies separate registered instructions and no tools. |
| Provider selection | `lib/agentModel.js` prefers ordered `VET_AGENT_MODELS`, then `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL`, then the SDK default where eligible. `lib/startupChecks.js` owns production checks. The production runbook lists OpenRouter and OpenAI as examples. The deployed provider list, processing region and applicable terms need deployment confirmation. |

## AC1 decisions pending

- Clinic chat currently takes staff-supplied owner contact, staff names and prices to populate typed proposals. Full-bill edits require costs already on file. The intake agent explicitly extracts owner details from free-text uploads. A policy forbidding these values in all model messages needs a decision on the replacement workflow or on permitted contexts.
- Owner names serve patient disambiguation and dated reminders. Confirm which contexts can continue using a first or full name.
- Clinical narratives and questions can quote contact details or staff names. Confirm how to handle these values when they occur inside an allowed text field.

Ask Rx keeps the initiating staff ID in local auditing and supplies the requester role to the model. The clinic visit projection preserves legacy `note` text.
