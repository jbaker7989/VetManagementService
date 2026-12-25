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

## Codex review round (findings 1 and 2)

- **Finding 1 (P2), fixed.** A visit whose post-operation patient is missing now always fails closed in `speciesRecoveryProblems`, even with a `withdrawalTime`. The refusal stays value-free and says "a visit whose patient is missing never meets them". An orphan the operation leaves unchanged is still not re-judged. The explicit, audited `--force-prescription --reason` override applies as before. Evidence: the unit orphan test, and a new e2e test where a checksum-valid crafted snapshot is refused through the real CLI with and without `--force`, with patients, visits, audit events, revisions and snapshots unchanged.
- **Finding 2 (P3), fixed.** The safety snapshot is now written inside the recovery write transaction (`snapshotBefore(t, state)`, from `lib/backups.js` to the store), after the in-transaction guard and before applying. Its contents are the pre-operation state that transaction read. A refusal at either guard, or any failure in the transaction, leaves no snapshot. Trigger names, id ordering, pruning and the "nothing changed" rule are shared with scheduled snapshots (`insertSnapshotIn`). `lastKey` is updated only after commit. Evidence: a new integration scenario on SQLite and PostgreSQL 16 that uses the real backup callbacks for both revert and restore.
- **Design note.** The per-directory in-process snapshot queue is no longer held across the store call. Holding it deadlocked any in-process caller that awaited a snapshot listing while a recovery was in flight. The database write transaction already orders the id, insert and pruning across processes, and `lastKey` remains only a "nothing changed" optimization. No invariant was weakened. The shared #52 rule, the force and reason path with its audit, the clinic, checksum, append-only and two-phase guard behavior are unchanged.
- **Docs corrected.** The runbook (#90 refusal line, #131 section, recovery paragraph, #53 retention line), the README recovery summary, and the spec and plan now say that a refused operation commits no safety snapshot at either guard, and that a missing patient is always refused.

### Review verification

- RED: 13 tests, 8 pass, 4 fail, 1 skipped on SQLite. PostgreSQL: 12 tests, 10 pass, 2 fail. Details are in `tasks.md` and in `evidence/red-review*.log`.
- GREEN: `node --test test/recovery-species-unit.test.js test/recovery-species-integration.test.js test/recovery-species-e2e.test.js test/extra-label-retest3.test.js` gave 18 tests, 17 pass, 0 fail, 1 skipped (PostgreSQL). `VET_PG_TEST_URL=… node --test test/recovery-species-integration.test.js` gave 12/12.
- Full: `VET_PG_TEST_URL=<local postgres:16-alpine> npm test -- --test-concurrency=2 --test-timeout=120000` on Node v24.20.0 gave 1224 tests, 1224 pass, 0 fail, 0 skipped, 0 todo (`evidence/full-suite-review.summary.log`).
- `git diff --check` on code and specs is clean. Additional changed file: `lib/backups.js`.
# Combined Codex validation

See [the batch validation record](../integration-138-142-131/converge.md) for exact acceptance mappings, historical
RED inspection and independent rechecks of missing-patient refusal, both recovery races, transactional snapshot
publication, force/reason boundaries and unchanged append-only history. Final Node coverage passes 1273/1273 with
PostgreSQL 16 and zero TODO/skips; integrated focused checks pass 384/384. Publication and exact-head CI evidence
are linked from the integration PR and issue #131; parent #133 remains open.
