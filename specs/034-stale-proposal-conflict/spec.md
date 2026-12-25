# Spec: stale proposals conflict instead of overwriting (#34)

**Type:** Bug · **Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-9.md` (#34, contract K3) · **Related:** #32 (approval bill preview), #139 (durable approvals persist `baseVersion`)

## Problem
Approving a proposal saves it even when the record changed after the proposal was made. A newer edit is lost
without warning, and the approval card showed a "before" value that was no longer true.

Reproduction (issue #34): a visit has a $100 vet fee (saved total $110 with the office charge). The agent proposes $200
(card: $110 → $220). Another session then sets the fee to $300 (saved total $330). Staff approve the pending proposal:
the total becomes $220 and the $300 edit is lost.

## User story
As clinic staff, when I approve a change that was proposed against an older copy of a record, I want the approval refused
and to be told to review the current record, so that I never silently overwrite a colleague's newer edit.

## Acceptance criteria
- **AC1 Recording (K3).** When an approval action is created, it records `baseVersion = { collection, id, updatedAt }` for the
  record it changes, from the same read that builds the approval card. A new-record proposal records `{ collection, id: null }`.
  It is a plain field on the action, so #139 can persist it with the action.
- **AC2 Checking (K3).** The approved change is applied with the `baseVersion` in its trusted store context. The store compares it
  with the stored record **inside** the save transaction (`commitChangeIn`), on SQLite and PostgreSQL. On a mismatch (another
  `updatedAt`, a deleted record, a different id or collection) nothing is saved: no record, revision, change event or request row.
- **AC2a Append-only visit proposals (coordinator decision).** The gate always records `baseVersion`. The store skips the comparison
  only when every proposed field other than `id` is append-only: `medications` or `treatmentLog`. Appending cannot overwrite a
  newer edit, and the card shows no "before" for those fields. It stays safe because the prescriber (re-read at approval), extra-label
  and controlled-substance checks still run against the **current** record inside the transaction. Any other field keeps the full
  check: `costs` (replaces), `followUp` (merges), `status`, `diagnosis`, `assignedVeterinarian`, `patientId`, and every patient field.
  So a mixed proposal (for example medications plus costs) still conflicts.
- **AC3 Outcome.** A conflicted approval ends as `conflict`:
  - the gate resolves the proposal with `{ approved: false, code: "conflict", reason }`;
  - it is audited as `approval.conflict` (outcome `denied`, target the approval action, metadata only the collection, source and
    reason `conflict`, never field values), and the workflow terminal is `failed` with reason `conflict`;
  - the HTTP approve route answers `409 { error, code: "conflict" }` and records `approval_apply` with reason `conflict`.
- **AC4 Paths.** This applies to patient and visit proposals from the chat agent (including upload confirmations, which reach staff as
  agent proposals) and from the MCP integration path: `GET /api/integrations/proposals/:id` reports `status: "conflict"`, and the MCP
  polling client treats `conflict` as a final outcome.
- **AC5 Told.** The agent's tool result says the record changed since the proposal, nothing was saved, and to read the current record
  before proposing again. The approval card shows "This record changed since the proposal; review the current record".
- **AC6 Unchanged.** Approving with no edit in between saves as before. A new-record proposal still saves. Assignment
  (`assignOpenVisit`) and direct staff edits carry no `baseVersion` and are unchanged.

## Out of scope
Refreshing the card's "before" values when a record changes (the conflict tells staff to review); persisting actions (#139);
a new workflow terminal state (the closed vocabulary stays, see converge deviations).
