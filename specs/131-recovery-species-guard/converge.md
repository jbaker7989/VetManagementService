# Converge: #131 recovery revert/restore species guard

Base: `origin/main` `1b0ab46`. Governing plan: `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md` section 6, copied unchanged into this branch.

## Acceptance review

- **AC1 (issue AC1).** Done. `revertChange` and `restoreState` (`lib/store.js`) build the exact post-operation `{ patients, visits }` and run `speciesRecoveryProblems` (`lib/speciesGuard.js`), which applies #52's `extraLabelProblem` per visit, the same rule `speciesChangeProblem` uses (moved into the same module, unchanged). The guard runs in a read before the safety snapshot and again inside the write transaction. A refusal is `PrescriptionRetentionError` `PRESCRIPTION_SPECIES` (409). It names only the visit ids (up to five, then `and N more`) and the override. Nothing changes. Tests: unit 1–4, integration revert/restore/race/malformed (SQLite and PostgreSQL 16), e2e, retest3.
- **AC2 (issue AC2).** Done. Only `forcePrescription: { reason }` (`--force-prescription --reason`) overrides it, through #53's `validateForceReason` (10 to 500 characters after trimming). `--force` does not override it. The override commits one `prescription.force_species` event (target change or snapshot, visit scope, `{ count, source: "recovery" }`, caused by the revert/restore event, same request id) and a protected `prescription_force_species` revision with the trimmed reason and the affected entries, in the same transaction. Tests: integration revert/restore, e2e (`export-events`).
- **AC3 (issue AC3).** Done. The `test.todo` in `test/extra-label-retest3.test.js` is now a real test, and it passes. The full suite reports `todo 0`.
- **AC4 (issue AC4).** Done. Updated `docs/devops/production-runbook.md` (recovery section, with commands, refusal text and the evidence to verify; retention table) and the README recovery summary.
- **AC5 (constitution III).** Done. New tests: unit `test/recovery-species-unit.test.js` (4), integration `test/recovery-species-integration.test.js` (5 scenarios × SQLite and PostgreSQL), e2e `test/recovery-species-e2e.test.js` (1), plus the converted retest3 test. Every new failing test failed first for the expected reason (`evidence/red.log`, `evidence/red-postgres.log`).

## Plan section 6 edge cases

`--force` alone; missing, blank, whitespace, 9-after-trim, 10-after-trim, 500 and 501-character reasons; a stray `--reason`; several visits and more than five; a missing post-operation patient (fails closed); valid non-food and valid withdrawal-time cases; an unchanged state not re-judged; malformed snapshot shape, duplicate ids, another clinic, an invalid id and a corrupt body (quarantined); races between precheck and write for both revert and restore; repeated forced revert and restore (idempotent: no second override event); no side effects on refusal (records, events, revisions, snapshots).

## Deviations and decisions

- **New module `lib/speciesGuard.js`.** `speciesChangeProblem` moved there verbatim, built on `visitExtraLabelProblem`, so normal and recovery paths share one rule. Normal-path messages are unchanged, and all existing #52 tests pass.
- **Affected-visit scope.** Only visits whose species context or extra-label entries the operation changes are judged (spec, Clarify). Unrelated legacy state never blocks a restore.
- **New action `prescription.force_species`** (the issue allowed it), not a reused `force_removed`, because nothing is removed. Archive classification of `prescription.*` already covers it.
- `lib/backups.js` needed no change. No schema, migration, adapter, storage-port, HTTP, env, prompt, roster/catalog (#138) or archive-role (#142) change.

## Verification

- RED: `node --test test/recovery-species-unit.test.js test/recovery-species-integration.test.js test/recovery-species-e2e.test.js test/extra-label-retest3.test.js` gave 16 tests, 6 pass, 9 fail, 1 skipped. On PostgreSQL 16 (pre-fix code): 10 tests, 4 pass, 6 fail.
- GREEN: same command gave 15 pass, 0 fail, 1 skipped (PG). `VET_PG_TEST_URL=… node --test test/recovery-species-integration.test.js` gave 10/10.
- Full: `VET_PG_TEST_URL=<local postgres:16-alpine> npm test -- --test-concurrency=2` on Node v24.20.0 gave 1221 tests, 1221 pass, 0 fail, 0 skipped, 0 todo (`evidence/full-suite.summary.log`).
- `git diff --check` is clean.
- Not run: `test:eval` replays (no prompt changes), `test:browser`, `test:docker` and `test:archive` (not touched by this bug).

## Changed files

`lib/speciesGuard.js` (new), `lib/store.js`, `scripts/restore.js`, `docs/devops/production-runbook.md`, `README.md`, `test/extra-label-retest3.test.js`, new `test/recovery-species-{unit,integration,e2e}.test.js`, `specs/131-recovery-species-guard/`, `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md` (identical copy).
