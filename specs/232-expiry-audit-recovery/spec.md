# Spec: #232 Preserve audit evidence when approval expiry is interrupted

**Issue:** [#232](https://github.com/jbaker7989/VetManagementService/issues/232), "Bug: Expiry sweep loses the terminal audit event after an append failure". **Type:** bug, P2. **Base:** `04b5977`. **Round:** 13 (plan-dev-round-13.md).

## Story
As a clinic auditor, I want expired approvals to have a durable and accurate terminal outcome even when audit storage is temporarily unavailable.

## Reported defect (reproduced, see evidence/red.log)
The expiry sweep took the expired row out of `pending_approvals` (`takeExpiredState` deletes it) in one transaction. It then appended `workflow.proposal_terminal` in a separate transaction. If that append failed, the row was already gone. The sweep still counted the proposal as expired. The next sweep found nothing, and restart recovery saw a proposal with no terminal and no row, so it recorded a generic `cancelled` (restart) instead of `expired`. The in-process timer had the same ordering (`take(anyAge)` and then append).

## Acceptance criteria
GitHub issue:
- **G1.** If the expiry terminal cannot be written, the decision remains durably recoverable and the failure is visible to operators. An expired proposal stays ineligible for approval.
- **G2.** After retry or restart, two sweepers converge on exactly one `expired` terminal with the original proposal link. A failed append is distinguishable from a finalized expiry in results.
- **G3.** Recovery preserves the expiry outcome when interrupted after claiming the expired proposal, including on PostgreSQL.

Round plan (these refine G1 to G3):
- **AC1.** Find expired proposals with the authority's existing time rules. Keep ineligibility for approval separate from durability of the expiry decision. Use either an atomic expiry-and-terminal transaction or a durable, fenced retry record. An audit failure stays recoverable and visible to operators. Keep the close and settle behavior for original process handles and for rows with no recorded proposal.
- **AC2.** Run two sweepers against one authority, with a failed append followed by a recovered one. Exactly one `expired` terminal is recorded, with the original proposal as causation. The sweep result distinguishes a failed attempt from a completed terminal. The expired proposal stays unavailable to approve or apply throughout.
- **AC3.** Restart recovery respects a pending expiry rather than reclassifying it as a generic cancellation. Exercise SQLite and PostgreSQL, including a process stopped after the claim. Older pending approvals keep working, and persistence changes are additive.

## Clarifications (Spec Kit clarify)
1. *Atomic transaction or fenced retry record?* Fenced retry record. The terminal goes through the workflow audit service (`workflow.proposalTerminal`, its `beforeAppend` health hook and closed-code error mapping) and the store's own audit write. Folding it into the state transaction would bypass that boundary, and it would not work for gates with an injected or in-memory state. The audit boundary's `(requestId, action)` idempotency already makes an identical repeated terminal return the earlier event, so a fenced retry cannot create a second terminal.
2. *Where does the retry record live?* On the same `pending_approvals` row, as `data.expiryClaim` (`claimedAt`, `attempts`, `failures`, `lastFailure`, `token`, `leaseUntil`). This needs no new table or column, so the change is additive. Rows written before #232 have no claim and are claimed normally.
3. *How is ineligibility kept separate from durability?* Claiming makes the row due at once (`expiresAt = min(expiresAt, now)`), so live reads, listing and non-internal takes never see it. Internal (any-age) takes refuse a claimed row. The row stays until its terminal is durable.
4. *Which clock?* The authority's existing rule: the transaction clock (`t.now()`, the database clock on PostgreSQL) or the injected host clock on SQLite. Lease expiry uses the same clock.
5. *What do results look like?* `gate.expireDue()` returns `{ finalized, pendingRetry, alreadyFinalized, dropped, outcomes: [{ id, outcome }] }`. `gate.sweepExpired()` keeps its numeric contract but counts only finalized expiries. Before this change it also counted failed attempts.
6. *How do operators see it?* A closed-code diagnostic `approval: expiry pending retry (<code>)` is logged on each failed attempt. The row keeps `failures` and `lastFailure`. No driver text or patient data appears. Metrics are #188's scope. The queue-depth gauge correctly excludes these rows because they no longer await a decision (see converge.md, finding F2).
7. *Stopped sweeper?* Its claim's lease (`EXPIRY_LEASE_MS`, 60 s by default, configurable per gate) lapses, and any sweeper can then claim the row again. `claimedAt` keeps the original decision time.
8. *What if a terminal is already durable when a claim is retried (a sweeper stopped after the append and before removal)?* The sweeper checks for an existing terminal first. The outcome is `already_finalized`, there is no second append, and the row is removed.

## Out of scope
PostgreSQL connection lifecycle (#234), startup storage selection (#211), metrics and alert rules (#188). The pre-existing `tool_call` request log that includes proposal arguments is not touched.
