# Converge: #196 CLN-01 Void or amend a saved prescription

**Base:** `397714a`. **Branch:** `r16-196`. **Node:** v24.20.0. **PostgreSQL:** a throwaway `postgres:16` Docker container on a random local port, with a random password that isn't recorded. It is removed afterwards. **Browser:** local headless Chrome (`QA_CHROME`).

## AC results
| AC | Result | Evidence |
| --- | --- | --- |
| I1 / AC1 | Met | POST `/api/visits/:id/prescriptions/:index/correction`. The request needs the expected name and `prescribedAt`, a nonblank reason of at most 500 characters and an idempotency key. Sign-off is rechecked in the commit transaction against the stable identity (`prescriberId` and `prescriberStaffId`), or against the older-entry evidence rule. The replacement goes through `applyVisit` (roster, location, owner, deceased, extra-label and DEA checks). A retry replays through the store's request row. |
| I2 / AC2 | Met | Originals are never rewritten. `prescriptionCorrections` is append-only and other write paths strip it. Each correction commits with its revision, audit event (`prescription.voided` or `prescription.amended`, no free text) and request row. Stale or already-corrected targets get 409. Of three parallel amendments, exactly one wins on both adapters. A failure rolls back and leaves no request row. Retention counts a dropped correction. Recovery can't remove a controlled correction even when forced (D8). |
| I3 / AC3 | Met | The correction row `void:<id>` or `amend:<id>` copies the original row, is signed by the prescriber and sits on the chain after the replacement's own row. Earlier rows are unchanged (deep-equal). `verifyControlledSubstanceLog` passes on SQLite and PostgreSQL. There is no schema change and no migration 008. |
| I4 / AC4 | Met | The visit view shows a state badge and text-only history with links (`#rx-<visit>-<index>`), plus the prescriber's form. The CSV has `correction`, `corrects_entry_id` and `status`, from a bounded lookup. The Rx context and owner summary skip corrected entries. The model view marks their state. Old visits read as all current. |

## Commands and counts
`evidence/red.log` and `evidence/green.log`.
- **Red, stage 1** (unchanged base). 3 test files, 0 pass and 3 fail, because the new modules don't exist. The browser test fails too.
- **Red, stage 2** (only the pure rules exist). 31 tests: 13 pass and 18 fail.
  - `correctPrescription is not a function` (13). The correction route answers 404.
  - The CSV has no correction or status columns. A dropped correction isn't counted. Voided entries still appear in the Rx context's current medications.
- **Red, stage 3** (recovery lock disabled). The forced restore of a pre-correction visit succeeded. 2 tests: 1 pass and 1 fail.
- **Targeted with PostgreSQL** (unit, integration, e2e and the storage contract): 42 tests, 42 pass. **Without PostgreSQL:** 36 tests, 36 pass.
- **Browser** (all 17 suites, `QA_CHROME`): 64 tests, 64 pass.
- **`npm test` without PostgreSQL:** 1754 tests, 1711 pass, 0 fail, 43 skipped (the existing PostgreSQL-only cases).
- **`VET_PG_TEST_URL=<pg-url> npm test`:** 1851 tests, 1851 pass, 0 fail, 0 skipped.
- **`git diff --check`:** clean.
- **Browser fixture updates.** 16 existing browser tests serve a fixed list of `public/` files. They now also serve `prescriptionHistory.js`, which `app.js` imports. Without it, 46 browser tests failed. On the base they all pass (63/63), and after the update 64/64 pass.

## Decisions taken during the work
- **D1** No controlled-log schema change. Correction rows reuse the columns with a prefixed `entry_id`, so the archive allowlist, the archive-reader grants and the SQLite-to-PostgreSQL map are unchanged. The migration 008 reservation is released.
- **D7 (coordinator review 1)** Sign-off uses stable identity, not display names. Older entries need save-revision evidence or are refused. The report status for the returned rows comes from the indexed `findControlledSubstances` lookup.
- **D8 (coordinator review 2)** Provenance reads only this visit's change revisions (`listRecordRevisions`, paged and bounded). A forced restore or revert can't drop a correction backed by a log row (`PRESCRIPTION_CORRECTION_LOCKED`). An ordinary correction follows #53's forced path (audited, kept in protected history), and the entry then reads as current.
- **Packaging:** `lib/prescriptionHistory.js` is canonical. `public/prescriptionHistory.js` is a test-enforced copy, because some servers copy `lib/` without `public/`. The full suite found this through `test/agent-registry.test.js`.

## Open items and follow-ups
- **Coordination with #209.** The store changes are a new `correctPrescription` section, a strip in `mutate()` and the append in `applyVisit`. The new tests seed through the store API, not bootstrap JSON, so they don't depend on #209's import removal.
- **New storage-port operations.** `listRecordRevisions` and `findControlledSubstances` are added to `AUTHORITY_TX_METHODS`. Any other branch that adds a fake transaction port has to implement them.
- **Possible follow-ups (not filed):**
  - A request flow where another vet asks the prescriber to correct an entry.
  - Billing for a voided entry, which is still a cost line.
  - Safety alerts still count voided entries (D6, conservative).
  - Older entries whose save revision is more than 2,000 change revisions deep for one visit are treated as unattributable.
- **Not run here:** Docker, archive and clinical/Rx replay suites, actionlint (no CI edits).
