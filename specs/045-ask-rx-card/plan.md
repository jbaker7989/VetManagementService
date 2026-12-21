# Implementation plan

Read constitution and round-one plan; follow K1–K6 without implementing other workers' features.
K5 is injectable rxStatus() in createApp (the repository's server factory), default enabled iff
rxAgent is non-null. K6 attaches calculateDose results and server-derived tablet suggestions using
the approved catalog section and stored patient weight. Neither comes from model output.

Use public/rx.js for DOM-only rendering, form state, API calls and pure payload helpers. Wire the
open visit button through app.js, using trusted /api/me role and /api/rx/status. All recommendation
text uses textContent. Existing approval queue displays both patient corrections and prescriptions.

Coordinator-approved scope extension (msg_869d7eb62ad3): add veterinarian-only audited clinical
GET /api/visits/:id/rx-context and validated POST /api/visits/:id/rx-proposals in a marked server
block. Add optional quantity and patient context fields in lib/schema.js. Context excludes owner
contact. Proposals use the existing approval gate/workflow, never direct writes. Recorded weight
time remains server-owned: changing it requires a newly confirmed weight, timestamped on approval.

Clarify: current medications are clinical history text on the patient, distinct from append-only
prescriptions on a visit. Dates may be reviewed/corrected as context but never forge weightRecordedAt.
Checklist/analyze: each acceptance criterion maps to automated tests below; the scope extension
resolves missing prefill and deterministic proposal boundaries without an LLM persistence handoff.

Additional coordinator permissions: msg_8c9138c0a2ac authorizes the optional, backward-compatible
approvalGate trace.onRecorded callback and its durability/failure tests. msg_462a7567fba7 authorizes
only the three new route-inventory rows in lib/httpAudit.js; its matching expected-read test changes.
All other modifications stay in the original file list or are new files.
