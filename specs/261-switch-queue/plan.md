# Plan #261

The Round 1 candidate is `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8` on `rounds-17-18-plan`. Historical replay uses `5d0c721` and `5f91340`, with [original evidence](../058-agent-switches/evidence/issue-261-red.log).

- **AC1, AC4.** Keep the existing keyset loop in `setAgentState` within one authority write transaction. Assert cursor progress, bounded queries, stable sequence across owner changes, live rows only, audit totals, and rollback.
- **AC2.** Keep recovery before fresh admission. Gate the workflow run-start append on the current claim and switch, using the same authority writer that serializes with switch changes. The root follows its committed admission and deeper hops check the callee's switch. Reconcile retry and deferral with the switch in their finishing write.
- **AC3.** Use the existing page clamp, two real authority connections, deterministic barriers, a scripted model, and authenticated HTTP with the normal background worker.
