# Tasks and acceptance mapping #131

- [x] T1 Read `AGENTS.md`, the constitution, the batch plan (section 6), issues #131/#52/#53/#140 and current `origin/main` (`1b0ab46`) source. Ran clarify, checklist and analyze (`spec.md`, `plan.md`). Copied the batch plan unchanged to `docs/product/02-planning-and-alignment/plan-issues-138-142-131.md`.
- [x] T2 RED: converted the `test.todo('follow-up #131: …')` in `test/extra-label-retest3.test.js` into a real reproduction (AC1, AC2, AC3).
- [x] T3 RED: **Unit** `test/recovery-species-unit.test.js` (4 tests), against a stub `lib/speciesGuard.js` that exports the planned names and throws `not implemented`:
  - several affected visits of a changed patient, in order, only extra-label entries carried; same answer as `speciesChangeProblem` (AC1)
  - valid outcomes not reported: non-food species, valid withdrawal time, labeled-only entries, an unchanged state, `null` vs absent species (AC1)
  - new, moved, changed-entry and orphaned (missing post-operation patient, fails closed) visits judged; malformed shapes never throw (AC1)
  - refusal: `PRESCRIPTION_SPECIES`/409, names visits only, no drug/patient/species/owner/detail text, five shown then `and N more`, duplicate and non-token ids, names `--force-prescription --reason` and `prescription.force_species` (AC1, AC2)
- [x] T4 RED: **Integration** `test/recovery-species-integration.test.js` (5 scenarios on SQLite, the same 5 on PostgreSQL 16 with `VET_PG_TEST_URL`), recovery API built exactly as `scripts/restore.js` builds it:
  - revert refused with no flag and with `--force`; missing, blank, whitespace, 9-character-after-trim and 501-character reasons refused; records, events, revisions and snapshots unchanged; padded valid reason accepted (trimmed); exactly one `prescription.force_species` (change target, visit scope, `{ count, source }`, caused by `patient.revert`, no reason text), no `force_removed`; protected revision keeps the trimmed reason and exact entries; repeat refused as changed-since, `--force` repeat writes no second override (AC1, AC2)
  - snapshot restore of a cattle snapshot with two affected visits refused naming both; blank reason and invalid id refused; nothing changed and no safety snapshot; 500-character reason (upper boundary) accepted and audited once (snapshot target, count 2, caused by `storage.restore`); repeated forced restore writes no second override; an unrelated valid restore needs no flag (AC1, AC2)
  - valid outcomes with no flag: food-animal revert when entries carry a withdrawal time, cat ← dog revert (AC1)
  - race: an entry landing (revert) or a species correction landing (restore) between the precheck and the write is refused inside the transaction and commits nothing (AC1)
  - malformed snapshot shape, duplicate ids and another clinic's snapshot refused before the guard, nothing changed (AC1)
- [x] T5 RED: **End-to-end** `test/recovery-species-e2e.test.js` (1 test, in `npm test`): the real `scripts/restore.js` child process against a temporary real store. Usage names `prescription.force_species`; revert refused (exit 1, empty stdout, `error:` line naming only the visit, no stack, no values) with and without `--force`; `--force-prescription` without `--reason`, blank/short/501-character reasons and a stray `--reason` refused; nothing changed; reasoned revert succeeds with the override note; restore of the captured bad snapshot refused with and without `--force`; a corrupt snapshot body is refused and changes no record or event; reasoned restore succeeds; `export-events` shows both overrides with visit scope, system actor and no reason; an unrelated valid restore succeeds with no override (AC1, AC2).
- [x] T6 GREEN: `lib/speciesGuard.js` (shared rule, evaluator, refusal), `lib/store.js` (`speciesChangeProblem` moved, guard in `revertChange` and `restoreState`, `recordForcedSpecies`), `scripts/restore.js` (usage, note).
- [x] T7 Runbook recovery and retention sections; README recovery summary (AC4).
- [x] T8 Focused and full suites, `git diff --check`, converge (`converge.md`).

## Failing-first evidence (`evidence/red.log`, `evidence/red-postgres.log`)

```
node --test test/recovery-species-unit.test.js test/recovery-species-integration.test.js test/recovery-species-e2e.test.js test/extra-label-retest3.test.js
ℹ tests 16  ℹ pass 6  ℹ fail 9  ℹ skipped 1 (PostgreSQL, no VET_PG_TEST_URL)
✖ follow-up #131 (retest3)                 -> Missing expected rejection (the bug: the revert succeeded)
✖ #131 e2e                                 -> usage has no prescription.force_species (the CLI accepted nothing new)
✖ #131 integration (SQLite) revert         -> Missing expected rejection
✖ #131 integration (SQLite) restore        -> Missing expected rejection
✖ #131 integration (SQLite) race           -> Missing expected rejection { code: 'PRESCRIPTION_SPECIES' }
✖ #131 unit (all 4)                        -> Error: not implemented (stub)
✔ valid outcomes, malformed snapshot       -> already-correct behaviour, kept as regression guards

VET_PG_TEST_URL=… node --test test/recovery-species-integration.test.js   (pre-fix store.js and restore.js, stub guard)
ℹ tests 10  ℹ pass 4  ℹ fail 6  (the same 3 scenarios fail on SQLite and PostgreSQL 16: "Missing expected rejection")
```

An earlier RED run failed because the fixture used the store's internal `backups` (which has no recovery source); the fixture was corrected to build the recovery API as `scripts/restore.js` does before the recorded run. After the implementation, one unit assertion was wrong (`/script/` matched the word "prescription"); the assertion was narrowed and no product code changed for it.

## Results (`evidence/green.log`, `evidence/green-postgres.log`, `evidence/full-suite.summary.log`)

See `converge.md`.

## Codex review round (two findings)

- [x] R1 RED, finding 1 (P2): a checksum-valid snapshot with a visit linked to a missing post-restore patient was accepted when the extra-label entry had a `withdrawalTime`.
  - **Unit** (`test/recovery-species-unit.test.js`): a missing patient with a withdrawal time is reported; so are an unknown patient id and an absent `patientId`; an untouched orphan is not re-judged; the refusal names the missing-patient rule.
  - **E2E** (`test/recovery-species-e2e.test.js`, new test): a crafted, checksum-valid `scheduled` snapshot row restored through the real CLI is refused with and without `--force`. The message names only the visit. Patients, visits, audit events, revisions and snapshots are unchanged.
- [x] R2 RED, finding 2 (P3): a race caught by the in-transaction guard left the safety snapshot committed.
  - **Integration** (`test/recovery-species-integration.test.js`, new scenario on SQLite and PostgreSQL 16): the real `lib/backups.js` callbacks, with a race injected after them through a store wrapper (no product test seam). A refused revert and a refused restore leave no safety snapshot, record, event or revision beyond the concurrent write. A successful restore and revert publish a `before-restore`/`before-revert` snapshot whose contents equal the pre-operation state.
- [x] R3 GREEN: `speciesRecoveryProblems` fails a missing patient closed. `lib/backups.js` writes the safety snapshot inside the recovery transaction through the store's new `snapshotBefore(t, state)` hook.
- [x] R4 Spec, plan, runbook and README claims corrected ("no safety snapshot" now holds for in-transaction refusals; missing patient always refused).

### Review RED (`evidence/red-review.log`, `evidence/red-review-postgres.log`)

```
node --test test/recovery-species-unit.test.js test/recovery-species-integration.test.js test/recovery-species-e2e.test.js
ℹ tests 13  ℹ pass 8  ℹ fail 4  ℹ skipped 1
✖ e2e orphan restore        -> "Restored snapshot …-abc131; previous state saved …" (the restore was accepted)
✖ integration race (SQLite) -> snapshots: 1 (actual) vs 0 (expected): the safety snapshot leaked
✖ unit orphan               -> [] (actual) vs [{ visitId: 'v1', … }]
✖ unit refusal              -> message lacks "a visit whose patient is missing never meets them"
VET_PG_TEST_URL=… node --test test/recovery-species-integration.test.js -> 12 tests, 10 pass, 2 fail (race, SQLite and PostgreSQL, snapshots: 1 vs 0)
```

Two test-construction mistakes were corrected before the recorded RED, and no product code changed for either. First, the race was injected through a `beforeApply` option that `backups.revertChange` does not forward, so no race happened; the race is now injected through a store wrapper. Second, the mid-state baseline was taken after the leaked snapshot. After the fix, two more test mistakes were corrected: a banned word ("withdrawal") that the new help text legitimately contains (the stored value is banned instead), and a deadlock from holding the directory queue across the store call. The second was fixed in the design: the queue is no longer held, and the database transaction already orders the id, insert and pruning.
