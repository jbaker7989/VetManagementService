# Plan for #254

[Issue #254](https://github.com/jbaker7989/VetManagementService/issues/254) · [Story spec](spec.md) · [Parent plan](../056-agent-handoffs/plan.md) · [Historical evidence](../056-agent-handoffs/converge.md#review-follow-up-coordinator-findings-13-bugs-254-and-255)

The candidate base is `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8` from `rounds-17-18-plan`. It already includes `6f04dc0056466f3ee74b2a81e3744fa5869bd35a`, which shipped the snapshot on the local feature branch alongside #255. Run a historical replay with the pre-fix `619361fec3c98064352dc615fdf46f464b0a40ff` handoff file. Run the story regressions on an isolated copy with only the snapshot removed to attribute failures to #254.

| Criterion | Code boundary and verification |
| --- | --- |
| AC1 | Trace `createHandoffs().root()` through `normalizeActor`, `authorizeHandoff`, descendant envelopes, and the message and refusal writers. `store.appendAgentMessage` commits each message with its audit event. Check exact snapshot fields, refusal behavior, and shared run attribution. |
| AC2 | Use captured unit messages and refusal events. Mutate the input role after root creation and verify the original denial. Verify the copy, then mutate clinic and nested scopes to exercise field isolation. |
| AC3 | Use the real SQLite and PostgreSQL clinic stores. Mutate identity during the root hop, attempt the disallowed Rx hop, change the clinic on the caller's object, and complete the allowed bill hop. Read matching message and audit rows and the one refusal. |
| AC4 | Use the OIDC fixture and normal HTTP approval of a visit-close proposal. Start the scheduled worker with the scripted specialist. Set a forged identity and run ID on model-visible arguments, request a listed Rx hop, and verify the original permissions and persisted evidence after the real draft arrives. The normal entry can pass on the red baseline because the worker adapter keeps trusted context out of model arguments. |

Reuse the parent fixtures and run the authoritative handoff and migration focused suite. Record red, green, and regression results in [converge.md](converge.md). No schema change is required for this story.
