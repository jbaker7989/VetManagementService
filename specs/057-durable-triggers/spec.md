# #57 MA-15: Durable event triggers and on-demand re-run for specialist agents

**Issue:** jbaker7989/VetManagementService#57 · **Depends on:** #55 (registry, merged) · **Round:** 17 (`docs/product/02-planning-and-alignment/plan-development-rounds-17-18.md`)

## User story

As front-desk staff, I want drafts (bill, summary, reminder) to appear automatically when a visit closes or a follow-up is booked, and to re-run them on demand, so routine paperwork is ready for review.

## Baseline (what #168 already shipped)

`lib/store.js` `commitChangeIn` queues jobs from `recordEvents()` in the change's transaction; `lib/agents/jobs.js` claims one under a lease with a claim token, retries after 1 and 5 minutes up to 3 attempts, parks the draft in session `agent:<agent>:<visit>` and cancels the earlier pending draft. The 2026-12-25 backlog check left #57 open because of the gaps below.

## Gaps this story closes

1. **Idempotency per (event, agent)** was incidental: the job id used a random revision id and the insert was an upsert that overwrote any row with the same id.
2. **Proposals were tagged with the agent only**, not with the triggering event.
3. **A crash after the proposal was stored but before the job was marked drafted** re-ran the model on recovery and replaced the stored draft (one pending draft, but a cancelled duplicate and a second model call).
4. **Not every attempt was audited:** an attempt whose worker died was only audited when it was the third one.
5. **UI:** the visit offered "Draft … again", showed the run list only when expanded, and said "failed", never "draft failed — re-run".

## Acceptance criteria (issue text) and refinements

- **AC1** Record events (`visit.closed`, `followup.scheduled`) commit an agent job row in the same transaction as the change; jobs are idempotent per (event, agent).
  - AC1.a The job id is a pure function of the change's audit event id, the trigger and the agent (`jobKey`), and the insert never overwrites an existing row.
  - AC1.b A rolled-back change commits no job; a replayed request (same request id) adds none.
- **AC2** A worker claims jobs with a lease, runs the agent, and stores its output as a proposal in the approval queue tagged with the agent and the triggering event; a crash mid-run is recovered without a duplicate proposal.
  - AC2.a The proposal carries `agent`, `event` (the job's event: a trigger or `staff.requested`) and the job id (internal).
  - AC2.b A worker that takes over an abandoned job whose draft is already stored and decidable adopts it: no model call, no second proposal, job `drafted` with that proposal id.
  - AC2.c Two workers in two processes over one authority never run one job at once.
  - AC2.d (#256) A stored draft whose proposal event was never recorded, or was recorded but not yet written back to the row, is completed with that event exactly once (the event append is idempotent per proposal id) and adopted; it is never cancelled and redrafted.
  - AC2.e (#58) A draft already stored before its agent was switched off is adopted and kept pending; switching off stops only work that has not produced a draft.
- **AC3** Staff can click "Re-run" on a visit for any enabled agent; a re-run supersedes the agent's previous pending draft for that visit; other agents' drafts are untouched. A disabled agent offers no button and the API answers 409.
  - AC3.a (#258) A Re-run of a job that is waiting out its retry backoff, or deferred, makes it due at once (attempts kept, so the bound of three holds; a deferred job still needs a provider; it runs on the record as it is now). Duplicate clicks name the one waiting job. A switched-off agent's Re-run is refused with 409 and leaves the backoff as it was.
- **AC4** A failed job retries with backoff (1 min, 5 min) up to 3 attempts, then shows "draft failed — re-run" on the visit; every attempt is audited (`agent.job`, `metadata.attempt` 1..3, including attempts whose worker died, reason `lease_expired`).
  - AC4.a (#257, fail closed) A job never moves past an attempt until that attempt's `agent.job` event is durable. The event's request id is derived from (job, attempt), so a retry or a lost acknowledgement never writes a second event. If it cannot be written the job is released still running, owing the audit (`owedAudit`), with the claim's attempt given back; after `AUDIT_RETRY_MS` (15 s) the next claim writes the owed audit first and only then moves on. Nothing else runs for that job meanwhile, and other jobs are unaffected.
- **AC5** A disabled agent's events are recorded (job row `skipped`, reason `agent_off`) but not run; the visit shows a safe "not run — switched off" status.

## Clarifications (Spec Kit clarify)

- Q: What is "the event" for idempotency? A: one trigger occurrence in one committed change, identified by the change's audit `eventId` plus the trigger name (one change can raise both `visit.closed` and `followup.scheduled`).
- Q: Does a staff re-run need idempotency? A: yes, an open (queued/running/deferred) job for the same (agent, visit) is returned instead of a new one (existing behaviour, kept).
- Q: Should an adopted draft that is not yet decidable (proposal event not recorded) be adopted? A: no; it can never be approved, so the existing path cancels it and drafts again.
- Q: Where is "draft failed — re-run" shown? A: on the visit's drafts panel, per agent, from the latest run of each agent; it loads when the visit row renders, so it is visible without expanding.
- Q: Event tag vocabulary in audit metadata? A: a new closed enum key `agentEvent` (`visit.checked_in`, `visit.closed`, `followup.scheduled`, `staff.requested`).
- Q (#258): does a Re-run end an existing backoff? A: yes (AC3.a); it was out of scope in the first pass and is now required.
- Q (#257): what happens when the attempt audit cannot be written? A: fail closed with a bounded retry (AC4.a), never silent.
- Out of scope: scheduled triggers; admin switch semantics beyond preserving a stored draft (#58).

## Test levels (constitution III)

| Level | Test | AC |
| --- | --- | --- |
| Unit | `jobKey` determinism/validation; `claimJob` marks an abandoned attempt; `failurePatch` backoff/terminal; UI `runText`/`latestRuns` | AC1, AC2, AC4, AC5 |
| Integration (SQLite and PostgreSQL 16) | transaction/rollback/replay idempotency; follow-up job; two-process claim; crash after stored draft adopted on the other process; attempts audited; re-run supersession and isolation; disabled agent recorded not run | AC1–AC5 |
| End-to-end (HTTP, OIDC sign-in, background worker) | staff approve a visit close through `/api/actions`, one job per agent, tagged drafts in `/api/actions`; failures to "failed" and Re-run recovers; disabled agent 409 and skipped status | AC1–AC5 |
