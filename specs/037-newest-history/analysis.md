# Preimplementation analyze

Specification, plan and tasks cover all issue AC with unit, real-boundary integration and normal-entry E2E evidence. No code or schema migration is assumed necessary beyond the explicit contract. Constitution gates remain mandatory including dependency maintenance.

Risks requiring explicit review: Sparse action pushdown must progress across chunks; snapshot reads precede self-audit; stale fetch completion must not clear newer loading state.

Status: ready for RED-first development; final analysis and converge remain pending. No acceptance claimed by planning alone.


## Worker post-implementation analyze (pre-converge)

- Datastore: `listEvents({ order: "desc", throughSequence })` is a bounded `ORDER BY sequence DESC LIMIT` primary-key range read. Store validation requires an explicit safe integer `throughSequence` for desc and rejects it for asc. The ascending default and the transaction-handle default are unchanged, and the handle now shares the same validation.
- Scan: descending position is "highest sequence not yet examined" (`0` = done), so sequence - 1 only runs on a sequence of at least 1, and watermark + 1 is never computed. Sparse filters make progress per scanned row across chunk and maxScan boundaries. A short fully consumed read ends the scan. Non-decreasing or out-of-bound rows are integrity errors.
- Cursor: v2 binds order, clinic and filters (the order is also in the fingerprint). v1 is accepted for asc only, with the legacy fingerprint. Refusals use the existing generic 400 and are recorded as `request_rejected`.
- Snapshot: the watermark is read before the scan and before the self-audit write. Descending first pages start at the watermark inclusive. Concurrent appends from another process and later self-audits are excluded (proven over real HTTP and spawned-server tests).
- UI: `aria-pressed` toggle button. Toggle, filter submit and opening a record reset paging. `createRequestGate` aborts the earlier fetch and drops stale success, error and finally updates. Export still sends no order.
- Shared files not touched: README route table (line 260) could mention `order`. That is a shared doc, so it is left for Codex to decide.
- Residual risks for review: `filter` evidence names gain `order` for desc reads (reusing the allowlisted name list, with no auditEvents change). A rollback refuses v2 cursors (the client restarts). One unrelated browser flake was observed once.

## Codex final local analyze

Requirements, clarified contracts, tasks, implementation and tests reconcile with the batch converge artifact. Each item has distinct NEW unit, real-boundary integration and normal-entry E2E coverage with RED evidence. Final independent Node 763, browser 27, Docker 19, clinical replay 36 and Rx replay 23 pass; security gate passes with one documented moderate advisory, no exception expansion. Review defects were sent to Claude and fixed RED-first. External publication/CI results are maintained separately before Complete.
