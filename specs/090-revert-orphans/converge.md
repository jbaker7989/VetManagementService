# Converge: #90 revert must not orphan visits or drop prescriptions

## Acceptance review

- **AC1.** `revertChange` refuses any revert that would delete a patient while a visit references it, with code `REVERT_PATIENT_HAS_VISITS` (409). `--force` and the prescription flags never override it. **Decision: always refuse, no cascade.** There is no safe archive target for live visits, so the operator reverts or reassigns the visits first. This is written in the runbook recovery section and in the CLI usage text.
- **AC2.** A revert that would delete a visit with any medication entry is refused (`PRESCRIPTION_RETENTION`, 409) unless `removePrescriptions: { reason }` (`--remove-prescriptions --reason`) is given, validated with #53's 10 to 500 character rule. The forced path commits `visit.revert_prescription_removed` (target the change, scope the visit, metadata `count` and `source` only) and a protected `visit_revert_prescription` revision with the reason and every removed entry, in the same write transaction as `visit.revert`. `--force-prescription` does not cover deleting a whole visit.
- **AC3.** Unit, integration (both adapters) and e2e tests cover every case the plan lists: the refused patient revert with nothing changed, the visit revert needing the flag, the audited forced revert, and a visit with no medications reverting as before.
- **K4.** Implemented exactly as written for #90. The restore decision logic and snapshot storage (#140) are untouched.
- **Guard timing.** One guard function runs in a read before the safety snapshot and again inside the write, so concurrent changes between the two cannot slip through, and a refusal takes no snapshot.

## Deviations and decisions

- **New file `lib/revertGuards.js`.** The pure helpers live in a new module, because `lib/prescriptionRetention.js` is not in the #90 file list. `lib/store.js` gains only its import and the new `revertChange` body.
- **One event, not two.** When `--remove-prescriptions` deletes a visit, it also covers the saved entries that #53 would count, so only `visit.revert_prescription_removed` is written (not `prescription.force_removed` as well). Reverts that keep the visit still use #53's guard and event unchanged.
- **Order of checks.** For a patient deletion the orphan check runs before the changed-since check, so the operator is never told to use `--force` for a revert that `--force` cannot allow.
- No schema, storage operation, HTTP route, env var or prompt text changed.

## Verification

See `tasks.md`: failing-first evidence (`evidence/red.log`), new tests green on SQLite and PostgreSQL 16, `npm test` with PostgreSQL 1098/1099 passed with 1 existing TODO and 0 failures, clinical replay 36/36, Rx replay 24/24.

## Changed files

- `lib/store.js` (`revertChange` and its import), `lib/backups.js` (`revertChange` pass-through), `scripts/restore.js` (arguments, usage, success note), `docs/devops/production-runbook.md` (recovery section).
- New: `lib/revertGuards.js`, `test/revert-orphans-unit.test.js`, `test/revert-orphans-integration.test.js`, `test/revert-orphans-e2e.test.js`, `specs/090-revert-orphans/`.
