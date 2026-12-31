# #257 Abandoned attempt audit recovery

[GitHub issue](https://github.com/jbaker7989/VetManagementService/issues/257) · [Parent MA-15 specification](../057-durable-triggers/spec.md)

The authoritative Round 2 plan is `docs/plans/bug-rounds-next-six.md` in the planning checkout at `35e348c47a991964f2933e74384b622614f6f32e`.

When an agent worker loses its lease, a replacement worker must durably account for the abandoned attempt before it can adopt a proposal, start another run, or move the job to a terminal state.

## Acceptance criteria

- **AC1.** A recovery claim keeps the audit obligation for the original attempt, even if the recovery worker loses its own lease. A failed audit append leaves the job open. One durable `agent.job` event for that job and attempt is required before any further work or terminal transition.
- **AC2.** An unconfirmed append schedules a retry after 15 seconds on the authority clock. Reclaiming the same obligation does not consume another model attempt. Unrelated jobs remain claimable. The current holder adopts a matching existing proposal before considering fresh work. A job with no proposal at its third exhausted attempt fails after the audit is durable.
- **AC3.** New unit, real SQLite and PostgreSQL integration, and HTTP/background-worker E2E tests exercise this recovery contract. Test names and evidence identify the acceptance criteria they verify.

## Clarifications

- The existing request ID derived from the job ID and attempt identifies the event across workers. An identical retry returns the committed event after a lost acknowledgement. A conflicting payload can represent an already recorded outcome, such as a success committed before a job-state update failed. Recovery checks that the stored event belongs to the same visit, workflow, agent, trigger, cause and attempt before relying on it.
- A recovery lease is fenced independently of the attempt being audited. The obligation stays attached through recovery until a fenced finish or atomic admission of the next run. On a lost acknowledgement or invalid clinic attribution, the job stays in audit recovery and diagnostics record the closed error code. A clinic binding error requires correction before retry can succeed.
- Clinic switches are evaluated after audit confirmation for fresh work. Explicit staff Re-run must keep pointing at a running job awaiting evidence, including after it reaches the 24-hour freshness cutoff. A stored proposal can still be adopted after a clinic switch because its run was already admitted. The case of an admitted third attempt with a durable proposal ends as drafted with three attempts.
