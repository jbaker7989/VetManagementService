# Spec: #151 Detect same-millisecond edits at approval

Issue: https://github.com/jbaker7989/VetManagementService/issues/151 (P2). Related: #34 (stale proposals conflict), #139 (durable approvals carry the base version), #88 (bulk upload create match), MA-15 (agent draft digests).

## Problem
#34 records a proposal's base version as the record's `updatedAt`, which has millisecond resolution. If edit B is saved in the same millisecond as edit A, `updatedAt` does not change, so a proposal based on A passes the check and overwrites B.

## Acceptance criteria
Issue text (verbatim):
- **I-1** The base version uses a value that changes on **every** save of the record, regardless of timing. The record's latest protected revision `seq` is a good candidate: it's strictly increasing and already written in the same transaction on both adapters. Proposals keep recording it, and approval compares it inside the save transaction.
- **I-2** Proposals stored before the change, which carry only `updatedAt`, still compare by `updatedAt` until they settle or expire.
- **I-3** Test: two saves of the same record with a frozen clock (the same `updatedAt`), then approving a proposal based on the first save, gives `conflict`. Run it on SQLite and PostgreSQL.

Round 12 plan ACs (these refine the issue ACs; mapping in brackets):
- **AC1** [I-1] Capture the latest protected revision sequence with the proposal's source record and compare it in the save transaction. Handle patient and visit targets, and any composite target that has a stale check today. Preserve the append-only rule and its current validation. A conflict must leave the newer record and its audit history intact.
- **AC2** [I-2] Preserve the existing `updatedAt` fallback for pending rows that have no revision version. Cover records imported or created before the sequence existed. Keep the on-disk change additive, and verify pending proposals across restarts.
- **AC3** [I-3] Freeze the save timestamp and make two edits of one record. A proposal based on the earlier edit must conflict, even though its timestamp matches the newer edit. Verify on both authorities.

## Out of scope
- The MA-15 agent-draft digest base (`fields` + `digest`) compares content, not time, so it does not have this bug. It is unchanged.
- #217 (durable-state test timing) owns `test/durable-state-*.test.js`. This story adds no tests there.
