# #256 Implementation plan

## AC1 durable evidence

`lib/agents/jobs.js` persists the workflow run ID before generating a draft. `lib/approvalGate.js` stores the draft and its event/job/agent/run identity. Use a run-derived proposal ID for new triggered drafts so recovery can find the original `workflow.proposal` event by request ID after staff removes the pending row. Existing pending rows with generated IDs are found by their stored tags. Reappend an incomplete draft's proposal event using its existing proposal ID, then persist the event marker. Keep a stored draft and its running job available for lease recovery when the append or marker write fails. Once a draft is durably recorded, failure to finish the job leaves its lease recoverable. Job finalization remains claim-token fenced.

## AC2 real persistence

In `test/ma15-recovery.test.js`, simulate stops before event append and after commit with a lost acknowledgement, and run a fresh approval gate and worker on SQLite and PostgreSQL. Inspect pending rows, all proposal events and job identity. Add an actual rejected append and a failed job-state write after durable proposal/attempt evidence, including a staff decision before takeover.

## AC3 eligibility and normal entry

In `test/ma15-durable-triggers.test.js`, exercise identity matching with in-memory state and confirm the existing real-store no-draft control invokes one model call under a new run. In `test/ma15-durable-triggers-e2e.test.js`, close a visit through authenticated HTTP, interrupt the original background worker before append, then verify the recovery worker and stale holder through HTTP and durable events. Retain last-attempt and switched-off adoption regressions.
