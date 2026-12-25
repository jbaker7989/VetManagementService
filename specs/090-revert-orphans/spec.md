# #90 Bug: revert must not orphan visits or drop prescriptions

## Problem

`store.revertChange(id)` on a change that created a patient deletes the patient. The only guard was that the patient itself had not changed, so visits that reference the patient (including their FDA prescription records) were left orphaned: `visit.patientId` pointed at nothing, the UI dropped them and the Rx route returned 404. Reverting a visit creation that had medications also deleted the visit's medication entries, which #53 requires to be kept for five years.

## Requirements and acceptance criteria

- **AC1 (issue AC1, plan K4).** A revert that would delete a patient is refused while any visit references it. This holds with and without `--force`. **Decision:** there is no `--cascade-visits`; the revert is always refused, because there is no safe archive target for live visits. The operator reverts or reassigns the visits first. The decision is documented in `docs/devops/production-runbook.md`.
- **AC2 (issue AC2, plan K4).** A revert that would delete a visit with medication entries is refused unless the operator passes `--remove-prescriptions --reason "<text>"`. The reason follows #53's `--force-prescription` rules (10 to 500 characters after trimming). The forced path records a dedicated `visit.revert_prescription_removed` audit event and keeps every removed entry, with the reason, in the protected revision history.
- **AC3 (issue AC3).** Tests: a patient creation with visits is refused and nothing changes; a visit with medications needs the flag; with the flag the revert is audited; a visit with no medications reverts as before.

## Clarify

- **Which entries count?** Any medication entry on the deleted visit, saved (`prescribedAt`) or not. The issue says "medication entries".
- **`--force`.** Never overrides either guard. It still only overrides the changed-since check.
- **`--force-prescription`.** Does not cover deleting a whole visit; K4 names `--remove-prescriptions` for that. When `--remove-prescriptions` applies, it also covers the saved entries #53 would count, so the operator needs one flag and one event is written (`visit.revert_prescription_removed`, not `prescription.force_removed` as well).
- **Reverts that keep the visit** (updates) are unchanged: #53's guard and `--force-prescription` still apply.
- **Refusal timing.** Every guard runs before the safety snapshot and again under the write lock, so a refused revert changes nothing, writes no event or revision, and takes no snapshot.
- **Audit content.** The event carries the change id as target, the visit id as scope and the entry count. The free-text reason never enters audit metadata; it lives only in the protected revision.
- **Schema.** No schema change (K1): the protected revision uses the existing `revisions` table with a new kind, `visit_revert_prescription`. No new storage operation, so the shared contract suite is unchanged; the new integration test runs on both adapters.
- **Out of scope.** Snapshot restore always restores a consistent pair of collections, so it cannot orphan visits. Reverting a visit update that moves it to another patient is not a deletion.

## Scenarios

1. A patient is created, then a visit for it. Reverting the patient creation, with or without `--force`, is refused with code `REVERT_PATIENT_HAS_VISITS` (409), naming the visit. Nothing changes.
2. After reverting the visit creation (no medications, no flag needed), the patient creation reverts.
3. A visit with a saved prescription: reverting its creation is refused (`PRESCRIPTION_RETENTION`), also with `--force` or `--force-prescription`; a short reason is refused. With `--remove-prescriptions --reason`, the visit is deleted and `visit.revert_prescription_removed` and a `visit_revert_prescription` revision are committed with the `visit.revert` event.
