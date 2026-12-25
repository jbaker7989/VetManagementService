# Plan: #34

## Design
- **`lib/approvalGate.js`**
  - `propose` reads the target once (as today) for the diff and records `action.baseVersion`:
    `{ collection: "patients"|"visits", id, updatedAt: existing?.updatedAt ?? null }`, or `{ collection, id: null }` for a new record.
  - `action.apply` passes `baseVersion` in the store context (trusted server code, never tool input).
  - In `approve`, a store error with code `PROPOSAL_CONFLICT` appends `approval.conflict` (best effort, never throws), then finishes the
    proposal as terminal `failed`, reason `conflict`, with the result `{ approved: false, code: "conflict", reason }`, and rethrows
    for the HTTP route (as for every other apply error).
- **`lib/store.js`**
  - `normalizeContext` carries a validated, frozen `baseVersion` (malformed is refused).
  - `commitChangeIn` checks it first, inside the transaction it already runs in, with `t.getRecord`. A mismatch throws
    `ProposalConflictError` (`code: "PROPOSAL_CONFLICT"`, `status: 409`), so the transaction rolls back. No new storage operation, so both
    adapters behave the same. Visit proposals whose every field other than `id` is `medications`/`treatmentLog` skip the comparison
    (AC2a); their prescriber, extra-label and controlled checks still run on the current record. Both (writes are serialized: SQLite `BEGIN IMMEDIATE`, PostgreSQL `SERIALIZABLE` plus the chain-head lock).
- **`server.js`** (coordinator-approved): the approve route's catch maps `PROPOSAL_CONFLICT` to `409 { error, code: "conflict" }`
  after recording `approval_apply` with reason `conflict`. **`lib/httpAudit.js`**: `conflict:409` on that route's rejections.
- **`lib/integrationProposals.js`**: `code: "conflict"` becomes `status: "conflict"`; `awaitIntegrationProposal` treats it as final.
- **`lib/tools.js`**: conflict-specific outcome text for the agent.
- **`public/app.js`**: a `409` with `code: "conflict"` refreshes the queue with the conflict message.

## Tests (written first)
- Unit `test/stale-proposal-unit.test.js`: the gate records `baseVersion` (update and create) and passes it to the store; the gate turns a
  `PROPOSAL_CONFLICT` into the conflict result, `approval.conflict` and the `failed`/`conflict` terminal; the store refuses a stale or
  mismatched `baseVersion` and accepts a current one; agent outcome text; the MCP bridge and polling client report `conflict`.
- Integration `test/stale-proposal-integration.test.js`, on SQLite and (with `VET_PG_TEST_URL`) PostgreSQL: the issue reproduction through
  the real gate and store; no-edit approve; new-record proposal; patient conflict; the agent tool path end to end through `createVetTools`.
- End-to-end `test/stale-proposal-e2e.test.js`: the real HTTP app; an MCP integration proposal, a concurrent edit, a staff approve over HTTP
  gives `409 conflict`, the MCP status is `conflict`, the newer edit survives, and the audit trail is value-free.
- Browser `test/browser/stale-proposal.browser.test.js`: the card shows the conflict message after a `409 conflict`.
