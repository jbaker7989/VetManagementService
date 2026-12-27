# #196 CLN-01: Void or amend a saved prescription

**Issue:** [#196](https://github.com/jbaker7989/VetManagementService/issues/196) · **Round:** 16 · **Priority:** P1 · **Points:** 5 · **Feature:** #173 CLN-001
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-16.md`, section "#196 CLN-01". #196 owns prescription correction operations and their display. Base `397714a`.

## Story
As a prescribing veterinarian, I want to void or correct a prescription I made by mistake, so that the record is right without deleting what was originally recorded.

## Acceptance criteria
The live issue criteria verbatim (I1 to I4), then the round plan's traceable criteria (AC1 to AC4). AC*n* refines I*n*.

- **I1** A void or amendment names the original entry, gives a reason, and needs the original prescriber's own sign-off (the #48 rule).
- **I2** The original entry stays, marked voided or superseded, with a link to its replacement; prescription retention (#53) covers both.
- **I3** A controlled-substance entry gets a correction row in its hash-chained log, never an edit.
- **I4** Reports and the visit view show the current state and the history.

- **AC1** A role-checked operation for a void or amendment with a nonblank reason.
  - AC1.a Revalidate the original prescriber and the sign-off policy at final commit: a different prescriber, a deactivated roster entry and an older entry with missing identity evidence are refused.
  - AC1.b A proposed replacement goes through the existing prescription safety and validation path.
  - AC1.c A retry returns the prior outcome without duplicating records.
- **AC2** The original item is preserved and linked to its replacement.
  - AC2.a Transitions, revision and audit records commit in one transaction under the existing retention rules.
  - AC2.b A stale or already superseded target is refused, and parallel operations cannot make two current replacements.
  - AC2.c A failure rolls everything back, and previously saved records (no correction data, no identity evidence) still read correctly.
- **AC3** A controlled entry gets a linked correction appended to the existing controlled-substance log.
  - AC3.a Earlier rows are never changed, and the chain still verifies through the existing supported API.
  - AC3.b The correction row, the state transition and the replacement are atomic.
  - AC3.c Examples use synthetic data and make no medical recommendations.
- **AC4** Reports and the visit UI show state and history.
  - AC4.a The original and replacement identifiers order and link the history.
  - AC4.b Text is rendered safely and staff access boundaries are kept.
  - AC4.c Exports, recovery paths and existing visit and prescription readers are verified against the new record representation.

## Clarifications (recorded decisions)
- **Q: How is an entry named?** Medication entries have no ID of their own and are append-only. The target is the visit ID plus the entry's position (`index`). The request must also echo the entry's `name` and `prescribedAt` (`expected`). A mismatch means the client saw a different record, so the request is refused as stale (409). The same pair is how catalog flags (`medicationIndex`) already refer to an entry.
- **Q: Who signs off (the #48 rule)?** The original prescriber does it personally, identified by stable identity, never by display name (coordinator review). Submitting the correction is the sign-off, because only that prescriber can submit it. There is no second approval queue.
  - From #196 on, every new prescription record gets two server-set fields: `prescriberId` (the roster ID, which never changes) and `prescriberStaffId` (the staff account linked at save time). Callers cannot set either.
  - To sign, the roster row `prescriberId` must still be *active*, re-read inside the commit transaction. It must still be linked to `prescriberStaffId`. The signed-in staff member must be that account, with the `veterinarian` role, in the configured clinic.
  - A rename keeps the identity, and the replacement takes the current roster name. A new vet reusing the name has another ID, so it never matches. A duplicate name doesn't matter. If the roster row is relinked to another account, neither account can sign (409 `identity_mismatch`).
  - As with #48, the only exception is local development: no `VET_CLINIC_ID`, under the test runner or in development mode. It is recorded as `local-development`.
- **Q: Older entries (saved before #196, display name only)? The compatibility rule.**
  - **Evidence.** The protected `change` revision that first put the entry at its position must carry the same name, `prescribedAt` and `prescribedBy`, and must name a staff reviewer. That reviewer is the #48 approval signer.
  - **Exactly one vet.** Exactly one active roster vet must be both linked to that reviewer and still hold the entry's prescriber name.
  - **The signer.** The signer must be that reviewer.
  - **Otherwise.** If any of this fails, the correction is refused with 409 `CORRECTION_IDENTITY_UNVERIFIED`. That covers no evidence (a legacy import, a local-development approval, a system reviewer), a different reviewer, a rename since, a namesake and duplicate names. It is never guessed.
  - **Bounded lookup.** It reads only this visit's change revisions, through the `(collection, record_id, seq)` index, in pages of 200, at most 10 pages. Beyond that the entry is treated as unattributable.
  - An entry with no `prescribedAt` is not a saved prescription record and is refused as stale.
- **Q: Reason rules?** The reason must be nonblank after trimming and at most 500 characters, with control characters stripped. It is stored in the visit's correction record, which goes to protected revision history. Audit metadata never carries it, because the audit vocabulary is closed.
- **Q: Where is correction state stored?** In a new append-only visit field, `prescriptionCorrections`, which only this operation writes. Every other write path strips it. Medication entries are never rewritten. Voided, superseded and replacement states are derived from the corrections (`prescriptionStates`).
- **Q: What may an amendment change?** The replacement is a complete new medication entry, appended to the same visit and validated like any new entry. Its prescriber is always the original prescriber, and the request may not name another. A controlled replacement needs the usual DEA checks and gets its own log row.
- **Q: Controlled log without a schema change?** The task asks for the established interfaces, so the log keeps its columns and migration 008 is not needed. A correction row copies the original row's drug, schedule, quantity, units, prescriber and registration. Its `entry_id` is `<kind>:<original entry_id>` (`void:` or `amend:`), its `approved_by` is the signer, its `event_id` is the correction's audit event, and its `prescribed_at` is the correction time, so the row shows in the export period when the correction was made. The existing `controlledLogHash` and `verifyControlledLogChain` cover it unchanged. The archive, the archive-reader grants and the SQLite-to-PostgreSQL migration are unaffected.
- **Q: How is the original log row found?** The rows with the same visit, `prescribed_at` and `drug_name` that are not corrections are taken in sequence order. The k-th of them belongs to the k-th entry in the visit with the same `prescribedAt`, `name` and `deaSchedule`, which is the order they were written in. A missing row refuses the correction (409) and changes nothing.
- **Q: Concurrency?** Both adapters serialize writes. The target state is re-read inside the write transaction, so the second of two parallel corrections sees the first and is refused (409). Retries are idempotent through a client `idempotencyKey`. The store request row replays the stored result for the same key and input, and a different input under the same key is a conflict.
- **Q: Retention (#53) "covers both"?** The original and the replacement are both saved entries, so the existing revert and restore guard already refuses to drop either. The guard is extended so a dropped correction record counts too, because undoing a void would otherwise silently make the entry current again.
- **Q: A forced restore or revert to a state before the correction (coordinator review)?**
  - **Controlled entry.** If the correction has a controlled-log row (`controlledEntryId`), recovery is refused even with `--force-prescription` (`PRESCRIPTION_CORRECTION_LOCKED`). The log row is immutable, so removing the visit's record would show the entry as current on the visit while every report shows it voided or superseded.
  - **Ordinary entry.** A correction of an ordinary entry follows the existing #53 forced path. It is refused unless forced. When forced, the removal is audited as `prescription.force_removed` (a count only) and the removed correction is kept in protected revision history. The entry then reads as current again. That is the documented meaning of a forced recovery, and no log disagrees with it.
- **Q: Readers?** `medications` keeps every entry, so the archive, export, catalog flags, the revert guards and old readers still work. Readers that mean "what the patient is on now" skip voided and superseded entries: the Rx clinical context's `currentMedications` and the owner visit summary. The Rx model view marks their state. Safety alerts keep counting recent entries, including voided ones. That over-alerts rather than missing a drug the patient may have been given (D6).
- **Q: Reports?** The controlled-substance CSV export keeps its date range and its 10,000-row limit, and gains three trailing columns: `correction`, `corrects_entry_id` and `status`.
  - **Status.** `status` is computed for the returned rows only. It comes from a bounded lookup of their own correction IDs (`void:<id>`, `amend:<id>`), through a new indexed port operation, `findControlledSubstances(entryIds)`, in chunks of up to 500 IDs. The log is never scanned.
  - **Corrections outside the window.** A correction made after the reporting window still marks the original as `voided` or `superseded`, because status is as of the export. The correction row itself appears in the export period that contains its correction time.
  - **Failure.** If the status lookup fails, the export fails closed with 503.
  - **Visit view.** The visit list API is unchanged. The page derives state and history from `prescriptionCorrections`.

## Checklist (requirements quality)
- [x] Every issue criterion maps to at least one plan criterion, and every plan criterion has a test (see `tasks.md`).
- [x] Authorization is stated for staff, machine clients, a different veterinarian, a deactivated or unlinked roster entry, a missing `prescribedBy`, and local development.
- [x] Errors are specified: 400 invalid request, 403 not the original prescriber, 404 no visit or entry, 409 stale, already corrected, missing log row or missing identity evidence, 422 replacement fails prescription validation.
- [x] Free text (the reason and replacement text) never reaches audit metadata or logs.
- [x] Compatibility: visits without `prescriptionCorrections` read as all current. Existing log rows and their hashes are unchanged.
- [x] Fixtures are synthetic (Rex, Dr. Priya Nair and similar), and no dose is presented as advice.
- [x] No new migration. The 008 reservation is released. There are two new indexed read operations on the storage port, `listRecordRevisions` and `findControlledSubstances`, with contract coverage on both adapters.
- [x] Coordinator review: stable identity, not display name. Bounded provenance and report lookups. Recovery cannot desynchronize the visit from the controlled log.

## Out of scope
A queue for a different vet to request a correction from the prescriber (follow-up candidate). Billing changes for a voided entry: costs are edited separately. Changing the controlled log schema.
