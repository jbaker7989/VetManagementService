# Requirements checklist (Spec Kit checklist)

- [x] Every acceptance criterion is testable and mapped to unit, integration and E2E tests (spec.md table).
- [x] Transactions: jobs are written inside `commitChangeIn`'s write transaction on both adapters; no job write outside it for events.
- [x] Idempotency key is deterministic and validated; insert is insert-if-absent under the serialized write transaction.
- [x] At-least-once worker delivery cannot yield two decidable drafts for one (agent, visit).
- [x] Lease expiry during a model call: the old worker is fenced by its claim token and cannot finish the job.
- [x] Every attempt (success, failure, abandoned) produces one value-free `agent.job` audit event.
- [x] Disabled agents: event recorded, never run; re-run refused with 409; UI hides the button.
- [x] Model output stays a proposal awaiting a human decision; nothing is applied by the worker.
- [x] Audit metadata stays closed-vocabulary and value-free (new enum `agentEvent`).
- [x] No new dependency, route, environment variable or migration; job rows stay in the existing `agent_jobs` state table.
- [x] Synthetic fixtures only; no clinic data to providers or logs.
- [x] Tenant: jobs and drafts use the store's bound clinic authority; no cross-clinic listing added.
