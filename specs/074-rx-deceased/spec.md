# Spec: Ask Rx refuses patients recorded as deceased (#74)

**Type:** Bug, deterministic, P2, 2 pts · **Found in:** review of #44 (MA-02) · **Part of:** #64 ·
**Round plan:** `plan-dev-round-11.md`, section "#74 Bug: Ask Rx refuses deceased patients".

## User story
As a veterinarian, I want Ask Rx to refuse a patient marked deceased, so that no prescription recommendation is
requested for, or logged against, an animal that has died.

## What happens on `main` (16d0db9)
- `POST /api/visits/:id/rx-consultations` checks that the visit and patient exist, but not `patient.isActive`.
  A consultation on a deceased patient (`isActive: false`, `deathDate` set) runs the Rx agent and is written to the
  permanent agent-to-agent log.
- The Rx agent's own patient lookup (`lib/rxAgent.js`) doesn't check it either.
- The UI shows Ask Rx for every patient with an open visit. `GET /api/patients` doesn't carry `isActive`, so the page
  can't tell.
- **Found while building this story:** the plan assumed the store already refuses a prescription for a deceased
  patient. It doesn't. `prescriptionProblem` returns `null`, and an approved `upsert_visit` with new medications is
  saved on a visit whose patient has `isActive: false`. The coordinator added the store rule to this story's scope
  (see `converge.md`).

## Acceptance criteria
- **AC1 Route refusal.** For an inactive patient, the route returns 409
  `{ error: "This patient is recorded as deceased", code: "PATIENT_DECEASED" }` (`Cache-Control: no-store`). This
  happens before any agent-to-agent message, model call or workflow run. The refusal is audited as `rx_consultation`,
  outcome `denied`, metadata `{ source: "ui", reason: "patient_deceased", status: 409 }`, with no record values.
- **AC2 Defence in depth.** The Rx agent's own patient lookup refuses an inactive patient (`code: "patient_deceased"`)
  before it logs or opens a session. That covers any other caller and a death recorded between the route's check and
  the agent's lookup. The route maps that result to the same 409 body, and the run and result audit record `denied`,
  reason `patient_deceased`.
- **AC3 UI.** No Ask Rx button for an inactive patient. `GET /api/patients` rows carry `isActive` (`p.isActive !== false`).
  `summarizePatient` and the model's views are unchanged. If a stale page sends the request anyway, the 409 text
  "This patient is recorded as deceased" shows, not the "switched off" text.
- **AC4 Revival.** A patient whose record is corrected (`isActive: true` again; the store clears `deathDate`) gets 200
  and can be prescribed for again.
- **AC5 No new prescription for a deceased patient (store rule, added in scope).** The store refuses NEW medication
  entries for a visit whose patient is inactive. The refusal is a `PrescriptionRecordError` with the message "This
  patient is recorded as deceased" (code `PRESCRIPTION_RECORD_INCOMPLETE`, public), raised both in the
  `prescriptionProblem` preflight and in the visit save inside the write transaction. It covers every write path: the
  approval gate, chat (`upsert_visit` tool), MCP proposals, Ask Rx prescription proposals. Structured upload writes
  patients only and can't add medications. Recorded medications, other changes to the visit (status, notes), revert
  and snapshot restore are unaffected. Both storage adapters.
- **AC6 Tests.** An active patient gets 200; an inactive patient gets 409 with no A2A rows and no model call (the stub
  counts calls); a revived patient gets 200; one browser test shows no button for a deceased patient. Plus unit,
  integration (both adapters) and end-to-end coverage for AC1–AC5.

## Out of scope
- How a patient is marked deceased or revived. #88 owns bulk upload's deceased/revive refusal.
- Moving a visit that already has prescriptions onto a deceased patient (`{ id, patientId }` only): no new entries are
  created, so this rule doesn't apply. The existing extra-label re-check still runs.
