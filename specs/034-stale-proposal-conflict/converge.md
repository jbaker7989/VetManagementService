# Converge: #34 stale proposals conflict instead of overwriting

| AC | Result | Evidence |
|---|---|---|
| AC1 recording | Met. `propose` records `action.baseVersion` from the same read that builds the card: `{ collection, id, updatedAt }`, or `{ collection, id: null }` for a new record. It is a plain field on the action, so #139 can persist it with the action as JSON. Legacy records without `updatedAt` record `null`. | unit 1–2 |
| AC2 checking | Met. The gate passes `baseVersion` in the trusted apply context. `normalizeContext` validates and freezes it, and refuses a malformed one. `commitChangeIn` compares it first, inside the write transaction, using only `t.getRecord`, so no new storage operation was needed. A mismatch throws `ProposalConflictError` (`PROPOSAL_CONFLICT`, 409) and the transaction rolls back: no record, revision, event or request row. | unit 5, integration on SQLite and PostgreSQL |
| AC2a append-only | Met (coordinator decision). The comparison is skipped only when every visit field other than `id` is `medications` or `treatmentLog`. The prescriber (re-read at approval) and the extra-label and controlled-substance checks still run on the current record in the transaction. Any other field keeps the check, so mixed proposals conflict. | integration "append-only", "mixed", "food animal"; existing concurrent-approvals test unchanged and passing |
| AC3 outcome | Met. The gate resolves `{ approved: false, code: "conflict", reason }`. It appends `approval.conflict` (denied, target the approval action, metadata only `collection`, `reason: conflict`, `source`) as best effort, and finishes the proposal with terminal `failed`, reason `conflict`. HTTP returns `409 { error, code: "conflict" }`, and `approval_apply` records reason `conflict`. | unit 3–4, integration 1, e2e 1 |
| AC4 paths | Met. Every proposal goes through `gate.propose`: chat, upload confirmations (agent proposals), the UI Rx proposal and MCP. The MCP bridge reports `status: "conflict"`, and `awaitIntegrationProposal` treats it as final. The MCP server's tool outcome maps it to failure/`error` (`agent-home/mcp/server.js` is unchanged, out of scope). | unit 7, e2e 1–2 |
| AC5 told | Met. The agent's tool result says the record changed since the proposal, nothing was saved, to read the current record and to propose again only if still needed. The card shows "This record changed since the proposal; review the current record." | unit 6, integration agent tool, browser |
| AC6 unchanged | Met. A no-edit approve saves, a new-record proposal saves, and assignment and direct edits carry no `baseVersion`. Approving an update for a record that does not exist keeps its previous result (500, `approval_apply` failure), because a missing record is left to the store's "No <type> with id" refusal. | integration 2–3, e2e 3, `cycle1-review` #16 |

## Deviations (all approved by the coordinator)
1. **`server.js`:** the approve route's existing catch maps `PROPOSAL_CONFLICT` to 409 and records `approval_apply` with reason
   `conflict`. Without it the route answered 500 and the card could not show the conflict.
2. **`lib/httpAudit.js`:**
   - `conflict:409` was added to the approve route's `ROUTE_INVENTORY` rejections.
   - `conflict` was also added to the HTTP audit metadata `reason` allowlist in the same file. Without it the sanitizer silently dropped the approved reason. `conflict` is already in #15's closed `METADATA_REASONS`.
3. **No new workflow terminal.** `TERMINAL_STATES` is unchanged, and the terminal is `failed` with reason `conflict`. This keeps the closed vocabulary that history, the archive and the PostgreSQL migration rely on. `approval.conflict` is the conflict's own value-free event. The gate result, the MCP status and the agent text all say `conflict`.
4. **Append-only visit proposals skip the comparison (AC2a),** so the existing three-concurrent-medication-approvals test passes unchanged.
5. **One `baseVersion` per action, not a list.** Each proposal changes exactly one record. K3's "for every record it changes" is therefore one object.

## Residual risks
- The version is `updatedAt` at millisecond resolution, as K3 specifies. An edit landing in the same millisecond as the proposal's own base write would not be seen. This is negligible for human-paced approvals, and the tests space edits by 5 ms.
- A revert that restores the exact base record also restores its `updatedAt`. A proposal based on that version then applies, which is correct, because the record matches what staff reviewed.
- The card's "before" values are not refreshed live. Staff learn about a stale card when they approve.
