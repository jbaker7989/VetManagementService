# Handoff root identity snapshot

Round 1 · [Issue #254](https://github.com/jbaker7989/VetManagementService/issues/254) · [Parent #56](../056-agent-handoffs/spec.md)

A handoff root accepts the server's trusted initiator. Changing the caller's object after the root starts must leave the chain's permissions and attribution as they were at root creation.

| Criterion | Required behavior |
| --- | --- |
| AC1 | Copy and freeze only `type`, `id`, `clinicId`, and `role` at root creation. The caller may still mutate its own object. Every descendant uses the root identity for authorization and the original run ID and identity for message and audit attribution. Refused hops write a refusal audit without a hop message. |
| AC2 | A unit test mutates the caller's object after root creation and verifies the independent frozen snapshot and a decision based on the original identity. |
| AC3 | An integration test mutates the caller's object during a permitted chain in a real clinic store. It verifies an allowed hop, a denied hop, and original identity and run attribution in persisted messages and audits. |
| AC4 | An E2E test closes a visit through authenticated staff HTTP approval. A scheduled worker runs scripted specialists. Attempts to change model-visible identity and run arguments leave later-hop permission and the draft's conversation and audit evidence tied to the workflow identity. |

## Clarifications

- The handoff snapshot consists of four scalar fields. General actor validation accepts `scopes`, which the handoff snapshot drops. Root creation rejects unknown actor fields and malformed actor values through `normalizeActor`.
- The clinic bind, pair allowlist, depth limit, switch, and budget still participate in decisions. Missing or mismatched clinic identity is tracked in [#255](https://github.com/jbaker7989/VetManagementService/issues/255).
- For normal entry, a fixture supplies the clinic agent's visit-close proposal. The signed-in staff approval commits the close and the scheduled worker consumes its durable event. The scripted specialist exercises the same callback as the production runner.

## Round 25 clarifications

- Staff and service principals need a valid actor ID to authorize a hop. Missing and unsupported roles also deny permission. The existing actor validator rejects malformed and unknown claims. Local anonymous access and the existing clinic-binding rules still apply. [AC1, AC2]
- Each root captures the source object independently. Retrying an issued root keeps its snapshot. A deserialized envelope is unissued. Its refusal records the executor, reason, and recognized target. [AC1, AC3]
- An authenticated staff Re-run is a second normal entry. Its body accepts `agentId` only. The HTTP admission audit uses the signed-in staff actor. The worker uses its workflow identity for both validation attempts, nested hops, and refusals. [AC1, AC4]
