# Clarifications for #193

| Path | Current model input |
| --- | --- |
| Clinic chat | `server.js` passes staff text and an optional recovery note to `lib/agentSession.js`. The in-memory session uses registered clinic instructions and the five chat tools. `lib/tools.js` returns full visits from list and approved writes. `lib/modelViews.js` retains owner first names in lists and ambiguous matches and full names in single records. |
| Intake | `lib/intake.js` wraps free-text uploads for pet and owner detail extraction. Intake only has the two proposal tools and uses the same approval-result paths as chat. Structured CSV and JSON bypass the model. |
| Ask Rx | `lib/rxAgent.js` supplies patient and visit IDs, canonical species and the staff question. The initiating veterinarian’s staff ID was embedded in the prompt before this change. Validation can send a follow-up prompt. Scoped read tools use `clinicalPatient` and `clinicalVisit`, plus two public FDA catalog tools. |
| Specialists | `lib/agents/jobs.js` supplies the request envelope and retry feedback. `lib/agents/specialists.js` projects services, billed item labels and fee descriptions for bill drafting, clinical text for summaries and triage, and owner first name for dated reminders. `lib/agents/specialistSession.js` supplies separate registered instructions and no tools. |
| Provider selection | `lib/agentModel.js` prefers ordered `VET_AGENT_MODELS`, then `VET_AGENT_PROVIDER` and `VET_AGENT_MODEL`, then the SDK default where eligible. `lib/startupChecks.js` owns production checks. The production runbook lists OpenRouter and OpenAI as examples. The deployed provider list, processing region and applicable terms need deployment confirmation. |

## AC1 owner decisions

- Owner contact, staff names and prices are local only. Staff use structured fields on the proposal card for chat and intake and a local editor for full bills. The normal approval and record-version checks apply to the merged change.
- Owner names are permitted for clinic chat patient lookup and disambiguation and the dated owner reminder only. New or updated owner names are entered on the local patient proposal card.
- Clinical notes and questions are permitted. Apply best-effort masking of email, phone and common street-address patterns, as well as recognizable currency and credential patterns and known staff names where available. The masks do not classify every address, identity or price in prose.
- The clinic owner must confirm provider, processing region, retention and terms in the clinic notice. Both existing production attestations depend on checking those details for every configured model and route.

Ask Rx keeps the initiating staff ID in local auditing and supplies the requester role to the model. The clinic visit projection preserves legacy `note` text.
