# Bug #341 · Fence agent draft publication

[Live issue #341](https://github.com/jbaker7989/VetManagementService/issues/341) was open when inspected on 2026-12-30 (last updated 2026-12-30T02:37:10Z). The reproduction candidate is `995896e2cad641134b263c9e0e2dcca3c3d5d401`. The prerequisite evidence tip is `9fd706e7b56f15c12a7b93d98a5a380bb13633a6`, and the child starts at its plan commit `a0219e537af959d9d4b8be30bc8cf96654fa99a0`.

On a synthetic visit close, stop worker A after its real cancellation step returns and before it inserts its draft. Expire the lease in the authority, let independent worker B finish, then resume A. Before the fix, both runs publish distinct drafts and events while the job points to B's draft.

## Acceptance criteria

- AC1: Proposal persistence is fenced by the current job claim and live lease at the same durable write boundary. A stale worker cannot publish after takeover.
- AC2: A successful takeover leaves exactly one proposal and one proposal-created event for the job; the durable row and audit refer to the same proposal/run.
- AC3: A stale worker finishing after takeover cannot overwrite the current proposal ID, emit a second success-attempt event, or cancel the current worker's draft.
- AC4: Unit coverage reproduces the check-to-publication race with deterministic barriers.
- AC5: Real SQLite and PostgreSQL integration tests use two stores/workers and verify the fencing boundary, single proposal, audit consistency, and recovery.
- AC6: Normal worker-entry end-to-end coverage proves one staff-visible draft remains after the stale worker is released.
- AC7: Preserve normal crash recovery from #256, #257 owed-audit recovery, clinic switches, and authorized Re-run behavior.

Use synthetic visits and scripted model responses. #344 owns failure-atomic replacement and supersession.
