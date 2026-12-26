# Plan: #74 Ask Rx refuses deceased patients

## Approach
One rule in a new module, used at every boundary that can start an Rx consultation or save a new prescription.

| Where | Change |
|---|---|
| `lib/patientStatus.js` (new) | `PATIENT_DECEASED` (fixed text), `PATIENT_DECEASED_CODE`, `isDeceased(patient)` (`isActive === false`), `deceasedBody()` for the route, and `deceasedPrescriptionError()` (a `PrescriptionRecordError`, which is public by its code). |
| `server.js`, `POST /visits/:id/rx-consultations` | After the visit and patient lookup and before the rate limiter, turn audit, workflow run and consult: `recordDenial` `rx_consultation`/`denied`/`patient_deceased`, then 409 `deceasedBody()`. Map an Rx agent `patient_deceased` result to the same 409 body, with the run and result recorded as `denied`. |
| `server.js`, `GET /patients` (projection only) | Add `isActive: p.isActive !== false`. `summarizePatient` is unchanged, so model views and evals are unchanged. |
| `lib/rxAgent.js` (patient check only) | After `findPatient`, return `{ ok: false, code: "patient_deceased" }` before logging or opening a session. |
| `lib/store.js` (prescription rule only) | `applyVisit` (called by `commitChangeIn` in the write transaction): throw `deceasedPrescriptionError()` when new `medications` are added for an inactive patient. `prescriptionProblem`: return `PATIENT_DECEASED` in the same case. Kept out of `commitChangeIn`'s body because #88 edits it this round. |
| `lib/auditEvents.js`, `lib/httpAudit.js` | Add `patient_deceased` to the closed reason lists (approved by the coordinator). `ROUTE_INVENTORY` is unchanged, because `rx_consultation` is already a listed denial for the route. |
| `public/rx.js` | `patientCanAskRx(patient)`; `jsonRequest` keeps `code`; `failureMessage` (now exported) shows the server's text for `PATIENT_DECEASED`. |
| `public/app.js` (button condition only) | `if (visit && rxUI && rxUI.patientCanAskRx(p))`. |
| `test/approval-security.test.js` | One assertion gains `isActive: true` (approved). It still pins the whole row, so no contact field can leak. |

## Why the store rule sits in `applyVisit`
`applyVisit` runs only inside `commitChangeIn` (the write transaction), with `patientOf` reading through the
transaction. It's the one place every saved visit change passes through, on both adapters, because it sits above the
authority port. Revert and restore write records directly (`t.putRecord`) and never call `applyVisit`, so recorded
history is never blocked. The rule looks only at new `fields.medications`, not at the visit's existing entries.

## Ordering at the route
404 for an unknown visit or patient → deceased 409 → rate limiter → turn audit → run → consult. A refused request uses
no rate-limit slot and starts no run.

## Risks
- A list consumer that pinned the exact `/api/patients` row shape: only `test/approval-security.test.js`, updated.
- #88 also edits `lib/store.js` (`commitChangeIn`) and `public/app.js`. My edits stay in `applyVisit`,
  `prescriptionProblem` and the one Ask Rx condition line, so the merges stay clean.
