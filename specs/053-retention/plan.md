# Implementation plan #53

Read the constitution, the round 5 plan (K4, K5, K6), the issue and the `lib/archive` pipeline. Contracts are binding.

## Design

- **`lib/storage/retainedTables.js` (new, K5).**
  - `RETAINED_TABLES` exactly as K5.
  - `RETAINED_COLUMNS` and `RETAINED_ID_COLUMN`: the archived column allowlist per table (every column except `seq`).
  - `minRetentionDays(minYears)`.
  - `presentRetainedTables(db)`: a `sqlite_master` check.
  - `openRetainedSource({ file })`: a read-only reader with `tables()`, `listRows(table, { afterSeq, limit })` and `close()`.
- **`lib/archive/retained.js` (new).**
  - Row projection and record validation.
  - Bounded batch planning by `seq`.
  - The retained lane for the generic delivery runner.
  - Policy coverage (`retainedPolicyRefusal`).
  - Retained reconcile.
  - `runRetainedArchiveCycle`, which iterates the registry, skips absent or empty tables and refuses a table with rows when the policy has no class for it.
- **`lib/archive/batch.js`.** `buildManifest` and `verifyManifest` take an optional manifest `format` and record checker. The audit defaults are byte-identical, so existing manifests and recordings are unchanged.
- **`lib/archive/delivery.js`.** The cycle body is extracted into `runLane({ lane, ... })`. `runArchiveCycle` passes the audit lane, so its behaviour is unchanged.
- **`lib/archive/verify.js`.** Audit classes keep global coverage. Retained classes are verified with the retained format and record checks. Each class gets its own coverage and a source-chain continuity check, reported under `report.retained`.
- **`lib/archive/reconcile.js`.** The per-checkpoint decision is reused for each retained class.
- **`lib/archive/restore.js`.** Adds an `archived_retained_rows` table to the isolated restore database.
- **`lib/archive/policy.js`.** A retained class must be `COMPLIANCE` with at least `minRetentionDays(minYears)`, and classification may not target it.
- **`lib/archive/errors.js`.** Adds `POLICY_RETENTION_REQUIRED`.
- **`scripts/archive.js`.** `run`, `health`, `reconcile`, `verify`, `restore` and `policy-check` also cover the retained classes.
- **`lib/prescriptionRetention.js` (new).** `droppedPrescriptions(beforeVisits, afterVisits)`, `validateForceReason`, the action name and the error.
- **`lib/store.js`.** Only `restoreState` and `revertChange` change. The guard runs before the safety snapshot and again under the write lock. The forced path inserts the `prescription_force` protected revision and the `prescription.force_removed` event in the same transaction.
- **`lib/backups.js`.** Only `restoreSnapshot` and `revertChange` change, to pass `forcePrescription`.
- **`scripts/restore.js`.** Adds `--force-prescription` and `--reason`, and updates the usage text.
- **Runbook.** Adds a retention and records-request section.

## Clarify, checklist and analyze

- Every AC maps to tests in `tasks.md`.
- **Files.** The changes stay inside the plan's #53 file list plus new files. They touch no `#80` functions in `lib/backups.js` (`snapshot`, `listSnapshots`, pruning).
- **Data.** Tests use synthetic temporary data only.
- **Routes and env vars.** No new HTTP route and no new env var.
- **Eval recordings.** No prompt text changes, so recordings are unaffected.
- **Real provider.** The real Object Lock coverage runs in `npm run test:archive`, which needs Docker. Unit, integration and e2e coverage in `npm test` uses a real SQLite authority, the real CLI, and an in-memory WORM transport that satisfies the role contract.
