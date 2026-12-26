# Spec: #88 bulk upload shows field changes and re-plans at confirm

**Issue:** #88 (Bug, P2, 3 pts) · **Round:** 11, Claude D · **Base:** `origin/main` 16d0db9 · **Branch:** `r11/88-bulk-upload-diff`

## Problem
A structured CSV or JSON upload previews only `{ action, name }` per row, then confirm saves each row as it was
planned at upload time. Staff can't see which fields will change on an existing patient, so a spreadsheet can quietly
mark a pet deceased, change its dose-driving weight or overwrite the owner's contact details. The plan also goes
stale: a row planned as "create" whose patient was created between preview and confirm becomes a duplicate patient,
and two rows for the same patient in one file both create patients.

## Acceptance criteria

**AC1: the preview shows a diff with high-risk fields flagged.**
- Each previewed row carries its row number and a before/after `changes` list built by `buildDiff` from
  `lib/approvalGate.js` (imported, not copied).
- On a row that updates an existing patient, a change to `isActive`, `deathDate`, `weightKg`, `owner.phone`,
  `owner.email` or `owner.address` is `highRisk: true`, and the row is `highRisk: true`. A weight re-confirmed at the
  same value isn't high-risk. New patients have no "before", so they aren't flagged.
- Field values appear only in the staff preview stream. Logs and audit metadata carry field names and counts only.

**AC2: high-risk changes need a per-row tick; deceased status is refused.**
- Confirm takes `checkedRows`, the row numbers staff ticked ("I've checked these changes").
- A high-risk row that isn't ticked is not saved. It's listed in the summary's `skipped` with its row number and the
  high-risk field names.
- A row that would mark a patient deceased (or create one as deceased) or revive one is always refused, in the
  preview and again at confirm, with "Mark a patient deceased from the patient's record". A tick doesn't override it.

**AC3: confirm re-plans every row against current data.**
- Each row is re-planned at confirm against the current record, and written with a version check that runs inside
  the store's write transaction (#34's `baseVersion`). A row is saved only if every change it would make now is a
  change staff saw at preview (same field, before and after). Otherwise it's rejected as "changed since preview".
- A row planned as "create" whose patient now exists (by id, or pet + owner name, the `findPatient` rule) is re-planned
  as an update under the same rule. A patient created after the re-plan read but before the write is caught inside
  the write transaction (`baseVersion.match`), and the row is re-planned again. It never creates a duplicate.
- Two or more rows in one file for the same patient (same existing patient, or the same pet + owner name for new
  ones) are all rejected, with a message naming the row numbers.

**AC4: tests.**
- The deceased flag shows as high-risk in the preview, and a bulk deceased change is refused.
- A weight change without the tick is skipped, and with the tick it saves.
- A patient created between preview and confirm gives an update or a rejection, never a duplicate, on SQLite and
  PostgreSQL.
- Duplicate rows in one file are rejected.
- One browser test covers the diff and the tick boxes.

## Store contract (coordinator approved, msg_6c1be05eb243)
`baseVersion` for a create may carry `match: { name, ownerName }`. Inside the write transaction the store refuses
the create with the existing value-free `ProposalConflictError` when a current patient matches by the same rule
`findPatient` uses. Without `match`, creates behave exactly as before (chat, MCP and approval creates are unchanged).

## Out of scope
- Rows without an owner name never match an existing patient (unchanged `planIntake` rule), so the in-transaction
  match check applies only when the row names an owner.
- Free-text uploads still go to the intake agent and its approval gate.
