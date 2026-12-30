# #258 · Make staff Re-run eligible immediately

[Issue #258](https://github.com/jbaker7989/VetManagementService/issues/258) follows [#57 durable triggers](../057-durable-triggers/spec.md), [#58 agent switches](../058-agent-switches/spec.md), [#261 switch admission](../261-switch-queue/spec.md), and [#257 attempt auditing](../257-abandoned-attempt-audit/spec.md).

## Acceptance criteria

- **AC1.** An authorized staff Re-run advances the selected visit and agent's queued or deferred retry deadline to the current job clock, or keeps an earlier deadline. The next eligible worker pass uses current visit data. Once it produces a draft, that draft supersedes the prior pending draft for the same visit and agent.
- **AC2.** Overlapping Re-runs for the same visit and agent resolve to the same open job. The deployment kill switch and clinic Off and Paused states deny a Re-run with `409`. If an admin commits Off while a staff request is waiting to append `agent.job_requested`, the staff request returns `409` with zero new jobs and zero successful request events.
- **AC3.** Unit, real SQLite and PostgreSQL, and authenticated HTTP coverage exercise immediate eligibility, duplicate clicks, and switch admission. The HTTP path verifies the draft through the staff view and uses the normal worker.

## Clarifications

- An accepted POST returns `202` and records one successful request event for its staff actor. Duplicate clicks share the job, while each accepted POST remains audited. Admission, the job write, and the success audit commit together.
- A running job retains its ID, lease, attempt count, and audit debt even after its freshness deadline. A later explicit request after eligible work reaches a terminal state can create a new job. Existing freshness and attempt limits still apply.
- A staff Re-run clears the deferred source digest so the draft can use changed visit data. Deferred work remains subject to provider availability. Pausing and resuming preserve future deadlines. Prior drafts stay visible until successful supersession.
- The existing route defines staff authentication and authorization. Staff Re-run and admin switch writes share the clinic authority's transaction order. An Off write after successful admission can still cancel queued or deferred work under the switch contract.
