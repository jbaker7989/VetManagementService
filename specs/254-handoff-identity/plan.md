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

## Round 25 follow-up

Live `main` at `6e1b6ef0343b0fa32905b2ed2681bf44296f072b` already includes the historical snapshot. Replay the first-hop mutation regression with only the issued root's identity reference reverted in an isolated archive. Run the claim and refusal attribution tests against unmodified `main` before changing production.

| Criterion | Verification |
| --- | --- |
| AC1, AC2 | Root-time role, clinic, and ID govern the first hop. A reused source provides independent snapshots with different decisions. Test omitted, malformed, and unsupported claims against actor validation and authorization. |
| AC1, AC3 | Use clinic-bound SQLite and PostgreSQL. Read the failed and successful retry rows and their linked audits. Verify that the audit for an unissued round-tripped envelope records the executor and reason only, plus the known target. |
| AC1, AC4 | Submit an authenticated HTTP Re-run with unexpected identity fields and assert refusal before queueing. Submit a valid request and start the scheduled worker. Force a validation retry and try replacing model-visible identity arguments. Assert the resulting draft and hop, refusal, and admission audit attribution. |

### Spec Kit analysis

The live issue defines AC1 for implementation and AC2–AC4 for unit, integration, and E2E coverage. T07 exercises first-hop authorization and snapshot ownership, T08 verifies durable attribution, and T09 uses the authenticated route and worker. T10 handles the gaps confirmed on the shipped base. See #255 for the clinic-binding policy.
