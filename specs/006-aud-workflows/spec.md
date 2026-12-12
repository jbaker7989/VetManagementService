# #17 Agent, MCP and background tracing

Issue https://github.com/jbaker7989/VetManagementService/issues/17. Normative contract: docs/product/02-planning-and-alignment/cycle-2-audit-development-plan.md (read the constitution first).

## Acceptance criteria
- AC1: Run initiation, tool start/outcome, proposal, human decision and committed change share a server runId and a causation chain. The stable executor (`system/agent` for agent sessions, the configured integration for MCP) is the actor. Initiator and reviewer are separate trusted fields. Protected reads commit the actual bounded scope before any data reaches the model or client, and audit outages fail closed.
- AC2: Standalone MCP outcomes are durably captured with no audit bytes, or any other non-protocol output, on stdout. Background snapshot, restart recovery and external delivery intents/outcomes use configured system principals.
- AC3: Approve, reject, expiry, cancellation, tool/agent failure, restart recovery and partial external completion are exercised deterministically without LLM credentials. Unsupported external transports are inventoried and never reported as sent.

## Event vocabulary (additive, closed)
Actions:
- `workflow.run_start`, `workflow.run_end` (requestId = runId)
- `workflow.tool_start`, `workflow.tool_result` (requestId = operationId)
- `workflow.proposal`, `workflow.proposal_terminal` (requestId = proposalId)
- `workflow.recovery`
- `delivery.intent` (requestId = operationId)
- `delivery.attempt`, `delivery.outcome` (requestId = operationId.a<n>)
- `system.snapshot`

New metadata enums:
- tool: list_patients, find_patient, upsert_patient, list_visits, upsert_visit, bulk_intake
- terminal: approved, rejected, expired, cancelled, failed
- delivery: pending, delivered, partial, failed, unknown
- channel: synthetic, email, sms, fax, web

New counts: attempt, deliveredCount, failedCount, checkpointSequence, scannedCount, toolCount.

New reasons: restart, cancelled, shutdown, session_closed, proposal_cap, tool_limit, agent_error, unsupported, unknown_outcome, transport_error.

The approved mutation's requestId is `<proposalId>.apply`; its causation is the HTTP decision event.

## Unsupported external providers (inventory)
No external transport is wired in this deployment: email (SMTP or email API), SMS, fax and outbound web all show `supported:false` in `lib/deliveryOutbox.js` `UNSUPPORTED_DELIVERY_PROVIDERS`. A request for one of these channels is recorded as a denied `delivery.intent` with reason `unsupported`. No outcome is ever recorded for it, and nothing claims an email was sent. `createSyntheticTransport` is a deterministic in-process transport for tests and drills only.
