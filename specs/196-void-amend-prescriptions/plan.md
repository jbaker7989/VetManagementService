# Plan: #196 Void or amend a saved prescription

## Design
### `lib/prescriptionCorrections.js` (new, pure)
```js
export const CORRECTION_KINDS = ["void", "amend"];
export class PrescriptionCorrectionError extends Error   // { status, code, expose: true }
export function parseCorrectionRequest(body)             // -> { kind, reason, expected: { name, prescribedAt }, replacement|null, idempotencyKey }; 400
export function correctionTarget(visit, index, expected) // -> entry; 404 no entry, 409 stale / not a saved record / already corrected
export function correctionSignOff({ entry, vets, actor, env }) // -> { prescribedBy, approvedBy }; 403 or 409 (missing identity)
export function correctionLogEntryId(kind, originalEntryId)    // "void:<id>" | "amend:<id>"
export function parseCorrectionEntryId(entryId)          // -> { kind, correctsEntryId } | null
export function findOriginalLogRow(rows, visit, index)   // the k-th matching non-correction row, or null
export function controlledCorrectionRow({ original, kind, approvedBy, eventId, correctedAt })
export function controlledLogStatus(rows)                // Map entry_id -> "voided" | "superseded"
export function saveEvidence(revisions, visitId, index, entry) // one page -> { reviewerStaffId } | null | undefined (next page)
export { prescriptionStates, currentMedications, historyLines, orphanCorrections } from "./prescriptionHistory.js";
```
### `lib/prescriptionHistory.js` (new, pure, browser-safe ESM, no imports; `public/prescriptionHistory.js` is a byte-identical copy, test-enforced)
`prescriptionStates(visit)` returns one item per medication index: `{ index, state, correction, replacedBy, replaces }`. `state` is `current`, `voided` or `superseded`. A correction applies only when its recorded target `name` and `prescribedAt` still match the entry at that index. `currentMedications(visit)` returns the current entries. `historyLines(visit, index)` returns plain text lines for the page. The server and the page use the same code. The copy exists because packaged and test servers copy `lib/` without `public/`, and the page can only load from `public/`.

### Store: `correctPrescription(input, context, { env })` (new section in `lib/store.js`)
1. Normalise the context. `requestId = "rxcorr-" + idempotencyKey`. Fingerprint the operation (`prescription.correct`), the input, the actor and the clinic. Replay from a read transaction first, then again under the write lock.
2. Inside `authority.write`:
   - Re-read the visit and check the target (`correctionTarget`).
   - Re-read the roster: `veterinarians.listIn(t)` for the database roster in the same transaction, otherwise `veterinarians.list()`.
   - For an older entry, read its save evidence with `t.listRecordRevisions` (this visit's change revisions, paged and bounded).
   - Run `correctionSignOff`, which checks the stable identity `prescriberId` and `prescriberStaffId`, or the older-entry rule.
   - If the entry is controlled, find the original log row (paged `listControlledSubstances`). A missing row is a 409.
   - Build the correction record: `{ id, kind, index, name, prescribedAt, replacementIndex, reason, prescribedBy, signedOffBy, correctedAt, controlledEntryId }`.
   - `commitChangeIn(t, "visit", { id, prescriptionCorrections: [correction], medications?: [replacement with prescribedBy = original] }, ctx + controlledApproval, …, action "prescription.voided" | "prescription.amended")`. This is the normal path: deceased, extra-label, roster, location and DEA checks, revision, audit, request row and the replacement's own controlled row.
   - Append the controlled correction row on the chain head (`hooks.beforeControlledSubstanceLog` sees it).
3. `applyVisit` appends `prescriptionCorrections`, as it does `medications`. `mutate()` strips `prescriptionCorrections` from all other visit input.

### Roster
`createDatabaseRoster().listIn(tx)` returns active entries in the consumer shape, read in the caller's transaction. `createRosterSlot` forwards it when the current roster has it.

### Retention
- `droppedPrescriptions` also reports a dropped correction record (`kind: "correction"`, index null), so reverting or restoring past a void is refused unless forced.
- `lockedCorrections` and `correctionLockRefusal` refuse any recovery that would drop a *controlled* correction, even when forced. This applies in both `restoreState` and `revertChange`, before the removal guard.

### Prescription identity (`lib/prescriptions.js`)
- `completePrescriptions` sets the server-set `prescriberId` and `prescriberStaffId` from the active roster.
- It refuses a prescriber name that matches more than one roster row.
- `pinnedPrescriberId` (the correction path only) chooses the prescriber by ID.

### Storage port (no schema change)
- `listRecordRevisions({ collection, recordId, kind, afterSeq, limit })` uses the existing `revisions_record` index on both adapters.
- `findControlledSubstances(entryIds)` takes at most 500 IDs and uses the unique `entry_id` index.
- Both are in the `AUTHORITY_TX_METHODS` inventory and covered by `test/storage-contract/authority.test.js`.

### HTTP: `POST /api/visits/:id/prescriptions/:index/correction`
- Machine clients get 403, and so do non-staff actors in a clinic-scoped deployment. Both denials are recorded.
- The body is parsed, then `dataStore.correctPrescription`. Errors map to status codes: the correction error's own status, `PRESCRIPTION_RECORD_INCOMPLETE` to 422, `REQUEST_CONFLICT` to 409. Each failure is recorded with action `prescription.correction` and a closed reason.
- The response, `no-store`, is `{ visitId, correction, prescriptions: prescriptionStates(record), replayed }`.

### Reports
- `controlledLogCsv(rows, { status })` adds the trailing columns `correction`, `corrects_entry_id` and `status`.
- The route keeps its range and row limit. It then calls `store.controlledSubstanceStatus(rows)`, a bounded lookup of those rows' correction IDs, and fails closed on error.

### Visit UI (`public/app.js`)
- Each prescription line gets `id="rx-<visit>-<index>"` and a state badge: `Voided`, `Superseded` or `Replacement`.
- The history lines are set with `textContent`: kind, reason, signer and time, with links to the replacement and the original.
- A veterinarian sees a "Void or amend" form on current saved entries. The server is still the authority.

### Readers (AC4.c)
- `clinicalContext().currentMedications` and the visit summary medications use `currentMedications`.
- `clinicalVisit()` adds `status` for non-current entries.
- Safety alerts are unchanged (D6).

## Decisions
- **D7 Stable identity (review).** Sign-off is checked against the roster ID and the staff link recorded at save time. Older entries need attributable evidence from their save revision, or they are refused.
- **D8 The controlled correction lock (review).** A forced recovery can't remove a correction that the immutable log records.
- **D1 No schema change.** Correction rows reuse the log's columns with a prefixed `entry_id`. A new column would ripple into the archive allowlist, the archive-reader grants (an exact-visibility check), the SQLite-to-PostgreSQL table map and storage contracts. The plan says to use the established interfaces, and migration 008 is not used.
- **D2 Sign-off is the act.** The prescriber submits the correction personally. A second queue would add a state with no added assurance.
- **D3 One correction per entry.** A voided or superseded entry is terminal. A replacement is a current entry and can itself be amended or voided, which forms a chain.
- **D4 Correction time in `prescribed_at`.** The correction shows in the period it happened. The derived `status` column marks the original in any export starting at or before it.
- **D5 Idempotency key from the client.** HTTP request IDs are per request, so the page sends a UUID per form submission.
- **D6 Safety alerts stay inclusive.** Counting a voided entry may over-alert, but it never hides a drug the patient might have been given.

## Test design
| Level | File | What it proves |
| --- | --- | --- |
| Unit | `test/prescription-corrections-unit.test.js` | Request parsing (kind, nonblank reason, expected, replacement only for an amendment, key). Sign-off matrix (same vet, different vet, deactivated, unlinked, missing `prescribedBy`, machine, local development). Target checks (stale, already corrected, not saved). States and links, including chains and legacy visits. Log ID round trip, original row matching, status and CSV columns. Retention counts a dropped correction. Readers skip non-current entries. |
| Integration | `test/prescription-corrections-integration.test.js` | Real SQLite store, and PostgreSQL when `VET_PG_TEST_URL` is set. Void and amend commit the visit, revision, audit and correction together. Refusals change nothing. A retry replays without duplicates. Parallel corrections leave one current replacement. A stale target is refused. Rollback on a log failure. A controlled void or amend appends a linked row, the chain verifies and earlier rows are byte-identical. The roster is re-read at commit, so a deactivation between pre-check and commit refuses. Revert is refused by retention. A legacy visit reads unchanged. |
| End-to-end | `test/prescription-corrections-e2e.test.js` | Real HTTP server, OIDC sign-in and SQLite. The prescriber's entry is approved through the normal queue. A different vet and desk staff are refused. The prescriber amends a controlled entry and voids another. `GET /api/visits` carries the history. The admin CSV shows the correction and status. The rendered history (shared module) is escaped. |
| Browser (supplementary) | `test/browser/prescription-corrections.browser.test.js` | Headless Chrome (`QA_CHROME`): the visit view shows the badges, history and links, escapes text, and posts the form payload. |
