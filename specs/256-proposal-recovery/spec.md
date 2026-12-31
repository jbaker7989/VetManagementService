# #256 Recover durable agent proposals

Source [GitHub issue #256](https://github.com/jbaker7989/VetManagementService/issues/256), parent [#57 specification](../057-durable-triggers/spec.md), integrated baseline `e2a83dcfe0152d313acc00b8fd73c0ccb9194bf8`, historical follow-up `da5398a6cf02304ccb3ca9cfbe967d74f09b6db3`.

- **AC1.** If the worker persists a proposal and stops before it records the proposal event or finishes the job, recovery adopts that proposal for the same event, agent and run. The event is durable once and the job names the original proposal. A prior staff decision does not erase evidence of the proposal.
- **AC2.** A red-first integration test on SQLite and PostgreSQL interrupts before event append and verifies exactly one proposal across all statuses, the original identity and tags, one repaired event and zero extra model invocations.
- **AC3.** A unit test covers exact recovery identity and unrelated drafts. An authenticated HTTP and normal-worker E2E test covers visit close, recovery and the visible draft/job outcome. An expired run with no proposal allows one new eligible attempt, with a new run ID.

## Clarify

- The visit and agent determine the approval session. Within that session, the job ID, trigger event, agent and persisted workflow run ID identify its draft. A later run may legitimately supersede the earlier draft.
- A crash includes an interrupted append or a rejected append after the proposal is stored. A lost acknowledgement can occur after the proposal event commits. Staff may decide a proposal before the job-state write succeeds.
- Adoption precedes the switch check for fresh work. Existing abandoned-attempt audit rules and the limit on new attempts still apply. A stale worker cannot change the recovered job.
