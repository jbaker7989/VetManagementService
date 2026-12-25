# Implementation plan #90

Read the constitution, the round 9 plan (section #90 and contract K4) and the issue. Contracts are binding.

## Design

- **`lib/revertGuards.js` (new).** Pure helpers, unit tested:
  - `referencingVisits(patientId, visits)`: the ids of visits that reference the patient.
  - `removedMedications(current, restored)`: every medication entry of a visit the revert deletes (`restored` is null).
  - `orphanRefusal` (`StorageError`, code `REVERT_PATIENT_HAS_VISITS`, 409) and `removalRefusal` (`PrescriptionRetentionError`, code `PRESCRIPTION_RETENTION`, 409, naming `--remove-prescriptions --reason`).
  - `VISIT_REVERT_PRESCRIPTION_ACTION` (`visit.revert_prescription_removed`) and `VISIT_REVERT_PRESCRIPTION_REVISION` (`visit_revert_prescription`).
  - A new file rather than an edit to `lib/prescriptionRetention.js`, which is not in the #90 file list.
- **`lib/store.js` (`revertChange` only, plus its import).**
  - New option `removePrescriptions: { reason }`, validated with #53's `validateForceReason`.
  - One `guard(t)` runs in a read before `beforeApply` (the safety snapshot) and again inside the write. In order: the orphan check for a patient deletion, the existing changed-since check, the removal check for a visit deletion, and #53's dropped-prescription check (skipped when the removal check covers the visit).
  - The forced removal inserts its event (caused by the `visit.revert` event, same `requestId`) and protected revision in the same write transaction. All `t.*` calls are awaited; no nested `authority.write`.
  - The result adds `removedMedications`.
- **`lib/backups.js` (the `revertChange` pass-through only).** Passes `removePrescriptions`.
- **`scripts/restore.js` (arguments).** Adds `--remove-prescriptions` (revert only), shares `--reason`, updates the usage text and the success note.
- **Runbook (recovery section).** The no-cascade decision and the `--remove-prescriptions` procedure.

## Clarify, checklist and analyze

- Every AC maps to tests in `tasks.md`.
- **Files.** Only the plan's #90 files plus new files.
- **Storage.** No schema (K1) and no new storage operation, so `AUTHORITY_TX_METHODS` and the contract suite are unchanged. The integration test runs on SQLite and, with `VET_PG_TEST_URL`, PostgreSQL.
- **Routes and env vars.** None.
- **Eval recordings.** No prompt text changes.
- **Data.** Synthetic temporary data only.
