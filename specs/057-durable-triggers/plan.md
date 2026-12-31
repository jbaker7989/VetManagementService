# Implementation plan

## Files

- `lib/agents/events.js`: `STAFF_EVENT`, `JOB_EVENTS`, `jobKey(eventId, event, agentId)` (validated, deterministic).
- `lib/store.js` `commitChangeIn`: job id from `jobKey(event.eventId, trigger, agentId)`; skip the insert when a row with that id exists (same transaction; writes are serialized on SQLite and PostgreSQL).
- `lib/agents/jobs.js`:
  - `claimJob` records `abandonedAttempt` when it takes a `running` job whose lease ran out.
  - `failurePatch(attempts, at)` is the single retry/terminal decision.
  - `process` audits an abandoned attempt (`lease_expired`) before anything else; adopts a stored, decidable draft for the same job (`approvals.draftFor`) instead of calling the model; `park` tags the proposal with `{ event, jobId }`.
  - Audit metadata adds `agentEvent`.
- `lib/approvalGate.js`: store `trigger` on the action; expose `event` in `listForStaff`; `draftFor(sessionId, jobId)` returns a decidable pending proposal id.
- `lib/auditEvents.js`: `agentEvent` closed enum (`JOB_EVENTS`).
- `public/agents.js`, `public/app.js`: "Re-run <name> draft" buttons, per-agent latest status loaded on render, "draft failed — re-run", "not run — switched off"; review card shows the triggering event.

## Follow-up (#256, #257, #258)

- `lib/approvalGate.js`: `recoverDraft(sessionId, jobId)` replaces `draftFor`: finds the job's stored draft and, if its proposal event is missing from the row, records it through `workflow.proposal` exactly as `propose()` does, then writes it back.
- `lib/agents/jobs.js`: `attemptRequestId`, `releasedPatch`, `AUDIT_RETRY_MS`, `rerunPatch`; `recordAttempt`/`conclude` write every attempt's audit before the job's next state; `process` flushes an owed audit first, then adopts a stored draft before the switch check.

## Data and compatibility

Old job rows (random ids) remain readable; only new rows use `jobKey`. Old stored proposals without `trigger` list with `event: null`. No schema migration: `agent_jobs` is a JSON state table on both adapters.

## Crash/race analysis

| Point of failure | Result |
| --- | --- |
| Crash before commit | Change and jobs roll back together. |
| Duplicate commit of the same request | Request replay returns the first result; no event, no job. |
| Two workers claim | `state.claim` is one serialized transaction; only one gets `running` with a claim token. |
| Crash during model call | Lease lapses; next claim audits the abandoned attempt and runs again (attempt n+1). |
| Crash after draft stored, before job finished | Next claim adopts the decidable draft: no model call, no second proposal. |
| Crash after draft stored, before proposal event recorded (#256) | Next claim records the event for the stored row (idempotent append per proposal id) and adopts it: no model call, one proposal event. |
| Crash after proposal event recorded, before the row says so (#256) | Same path; the append returns the stored event, so still one proposal event. |
| Attempt audit cannot be written (#257) | Job released still running with `owedAudit` and the attempt given back; the next claim (after 15 s) writes it first; the job does not run or finish meanwhile. |
| Audit written but its acknowledgement lost (#257) | Retry uses the same (job, attempt) request id: the stored event is returned, never a second. |
| Agent switched off while a stored draft's job is abandoned (#58) | Adopted as drafted; the draft stays pending. |
| Re-run during a backoff or deferral (#258) | `rerunPatch` makes it due now; duplicate clicks return the same job; switched off: 409 before anything changes. |
| Old worker resumes after takeover | Claim token mismatch: `holds`/`finish` refuse; it cannot park or finish. |
| Third attempt's worker dies | Fourth claim audits attempt 3 `lease_expired` and marks the job failed. |
| Agent switched off mid-run | Draft discarded, job `skipped` (existing). |

## Analyze (Spec Kit analyze)

- Coverage: AC1–AC5 each have unit, integration (both adapters) and E2E assertions; no orphan task.
- Consistency: the spec's vocabulary (`agentEvent`, `staff.requested`, `lease_expired`) matches the audit enums; the UI strings match the issue text.
- Constitution: tests first with recorded red evidence; three levels; synthetic data.
- Risks recorded in converge.md.
