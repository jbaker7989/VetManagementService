# Verify clinic identity on agent handoffs

[Issue #255](https://github.com/jbaker7989/VetManagementService/issues/255) · [Parent handoff spec](../056-agent-handoffs/spec.md) · [Root snapshot contract](../254-handoff-identity/spec.md)

The Round 2 base is `ea6a8b47b040fc4ed9f3f0a5d467e31d0773a0b2` on `jbaker7989/round1-bug-integration`. The [Round 17 review](../056-agent-handoffs/converge.md#review-follow-up-coordinator-findings-13-bugs-254-and-255) added strict clinic equality when the engine receives a clinic ID. A handoff using an already bound datastore must enforce that binding even if the worker or engine configuration omits the clinic or names another clinic.

## Acceptance criteria

- **AC1.** For a clinic-bound handoff, refuse staff with an absent, null, or different clinic ID with `clinic_mismatch`. Stop before any request row or callee invocation. Record a durable `agent.handoff_refused` denial in the datastore's clinic with its trusted executor, run ID, reason, and participant codes. Omit the unverified initiator.
- **AC2.** Allow a valid same-clinic staff initiator with a permitted role. Allow a same-clinic system initiator with the `service` role for agents with event triggers. The usual worker initiator is `agent-workflow`. A service initiator still requires the matching clinic and cannot reach staff-only agents. Preserve unbound local behavior and the original identity and run ID on authorized messages and audit events.
- **AC3.** Verify missing, mismatched, and valid identity in a unit test of the policy, integration tests using SQLite and PostgreSQL, and authenticated HTTP visit close followed by the scheduled worker with a scripted model.

## Clarifications

- For authorization, the datastore's durable clinic binding takes precedence. An explicit clinic still binds the engine with an unbound store. The caller's actor is never the source of the clinic boundary.
- Root identity validation remains the #254 contract. Absent and null clinic IDs produce a frozen snapshot with `clinicId: null`. Empty strings, malformed tokens, and non-string clinic IDs fail trusted actor validation before an envelope exists. Mutating the original actor after root creation cannot repair an absent or foreign clinic or invalidate a matching clinic.
- A foreign worker can fail at the existing workflow run admission audit before the handoff. The job stays running with an owed failed-attempt audit when that audit also refuses foreign attribution. A missing worker clinic on bound storage can reach the handoff gate. A handoff refusal and the worker's attempt audit are separate records.
