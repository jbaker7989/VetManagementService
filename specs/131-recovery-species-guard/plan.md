# Implementation plan #131

Read: `AGENTS.md`, `.specify/memory/constitution.md`, the batch plan section 6, issues #131, #52, #53, #140, and current `origin/main` (`1b0ab46`) `lib/store.js`, `lib/backups.js`, `lib/prescriptionRetention.js`, `lib/revertGuards.js`, `lib/extraLabel.js`, `scripts/restore.js`.

## Design

- **`lib/speciesGuard.js` (new, pure).**
  - `visitExtraLabelProblem(visit, species)`: #52's rule for one visit (`extraLabelProblem` over its `extraLabel: true` entries).
  - `speciesChangeProblem(existing, fields, visits)`: moved verbatim from `lib/store.js`, now built on `visitExtraLabelProblem`. Same messages.
  - `speciesRecoveryProblems(current, proposed)`: post-operation evaluator over `{ patients, visits }` pairs. Returns `[{ visitId, patientId, entries }]` in proposed-visit order.
  - `speciesRefusal(operation, affected)`: `PrescriptionRetentionError` code `PRESCRIPTION_SPECIES`, value-free.
  - `PRESCRIPTION_FORCE_SPECIES_ACTION = "prescription.force_species"`, `PRESCRIPTION_FORCE_SPECIES_REVISION = "prescription_force_species"`.
- **`lib/store.js`.**
  - Import `speciesChangeProblem` from the new module (removing the local copy).
  - `revertChange`: the existing `guard(t)` builds the proposed post-operation collections (current collection with the record replaced by `change.before`, or removed) and runs `speciesRecoveryProblems`. Refuses without a valid `forcePrescription.reason`. Runs before `beforeApply` and again inside the write.
  - `restoreState`: the precheck read and the in-transaction check both evaluate the snapshot's patients and visits against the current ones.
  - `recordForcedSpecies(t, …)`: one `prescription.force_species` event (target, visit scope, entry count, `source: "recovery"`, caused by the restore/revert event, same request id) and one protected revision with the reason and affected entries. Result carries `forcedSpeciesVisits`.
- **`lib/backups.js`** (revised after Codex review, finding 2). It adds `insertSnapshotIn(t, …)`, the one id/insert/prune routine shared with scheduled snapshots, and `withSafetySnapshot(trigger, run)`. That passes `snapshotBefore(t, state)` (the safety snapshot, written in the recovery transaction) and `beforeApply` (legacy file import) to the store. It returns the committed `safetySnapshotId` and updates `lastKey` only after commit. The per-directory queue is not held across the store call.
- **`lib/store.js` hook.** `restoreState` and `revertChange` call `snapshotBefore(t, before)` inside the write after the in-transaction guard and before applying. The result carries `safetySnapshotId`.
- **Finding 1.** In `speciesRecoveryProblems`, a missing post-operation patient is reported regardless of the entries. The refusal adds "a visit whose patient is missing never meets them".
- **`scripts/restore.js`.** Usage text and the success note (`overrode the species check for N visit(s) (audited as prescription.force_species, kept in revision history)`). Argument rules are unchanged: `--force-prescription` already requires `--reason`.
- **Docs.** Runbook recovery section and README recovery summary.

## Clarify, checklist and analyze

- **Checklist (requirements quality).**
  - [x] Every AC has a test in `tasks.md` (AC1–AC5).
  - [x] Error contract stated (code, status, content, exclusions).
  - [x] Actor: the recovery CLI system actor, unchanged; no new authorization surface (CLI is admin-only, not HTTP).
  - [x] Rollback semantics: refusal before safety snapshot; in-transaction refusal rolls back the whole write.
  - [x] Audit: event metadata has no free text; reason only in the protected revision.
  - [x] Boundary values: reason 9/10/500/501 after trim; blank; missing; five vs six visit ids.
  - [x] Adversarial: `--force` alone, corrupt snapshot, malformed snapshot shape, missing patient, race, repeated operation.
- **Analyze (consistency).**
  - No duplicate policy: the recovery evaluator and the normal path share `visitExtraLabelProblem`.
  - No contradiction with #53: same flag, same reason validator, distinct action so archive classification `prescription.*` already covers it.
  - No contradiction with #90: #90 checks run first; a revert that deletes a record removes it from the proposed state.
  - No overlap with #138 (roster/catalog) or #142 (archive role/migrations): no adapter, migration or archive file changes.
  - Storage: no new authority-port method; integration runs on SQLite and, with `VET_PG_TEST_URL`, PostgreSQL.
