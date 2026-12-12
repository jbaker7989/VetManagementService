# Plan #17

Follow the committed cycle-2 architecture and ownership contract.

## Modules
- **lib/workflowAudit.js** (new): run and operation context, executor principal, disclose-before-return, proposal and terminal events, terminal latch, closed reasons, restart recovery with checkpoint, watermark and scan budget.
- **lib/deliveryOutbox.js** (new): durable intent → attempt → outcome with stable operationId dedupe, partial retry and unknown-after-crash recovery, a synthetic transport, and the unsupported-provider inventory.
- **lib/approvalGate.js**:
  - backward-compatible optional final args: `propose(..., trace)`, `approve(..., context)`, `reject(sessionId, id, reviewer, context)`
  - new `cancel`, `cancelSession`, `cancelAll`, `describe`, `whenRecorded` and `whenSettled`
  - a proposal is durable before any decision and settles exactly once
- **lib/tools.js**: traced reads and writes when the session has a current run; the legacy untraced path is unchanged. Adds `createSessionTools`.
- **lib/agentSession.js**: stable `agentExecutor(clinic)`, a shared workflow, a per-turn run ref passed via `getOrCreateSession(sessionId, context, actor, run)`, and disposal or idle expiry cancelling pending proposals.
- **server.js** (owned sections only):
  - chat and free-text intake start a run caused by the durable `agent_turn` event, and `runTurn` always records `run_end`
  - approve and reject decision events carry the gate's runId and pass `{requestId, causationId: decisionEvent}`
  - `start()` runs guarded restart recovery and delivery unknown-recovery, records `system.snapshot` events (scheduled and shutdown), and cancels pending approvals durably on drain
  - `app.locals.ensureClinicBinding` exposes the existing binding check to these hooks
- **agent-home/mcp/server.js**:
  - imports `./stdio.js` first, which sends console output to stderr and loads dotenv quietly
  - calls `assertClinicConfiguration({dataStore, clinicId})` (from #25) before bind or read
  - one durable run per connection; tool start, disclosure, mutation causation and failure outcome for each call
  - records `run_end` on stdin end or SIGTERM
  - the `run()` diagnostics wrapper is unchanged, so stderr `tool_call` lines are preserved
- **lib/auditEvents.js**: closed-vocabulary additions only.
- **lib/httpAudit.js**: a one-line additive `runId` pass-through in `buildAuditInput`, so the HTTP decision joins the run. This is outside the listed #17 files; flagged to the coordinator.

## Tests first
Unit, real-SQLite integration and normal-entry E2E tests, all mapped in tasks.md.
