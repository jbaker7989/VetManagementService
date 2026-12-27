# #56 MA-14: Allowed agent pairs, depth limit and loop prevention

Issue: https://github.com/jbaker7989/VetManagementService/issues/56 (depends on #55 MA-13, done). Epic C, P1, 5 points.

As a security reviewer, I want agents to call only the agents they are explicitly allowed to, at most two levels deep, so hand-offs stay auditable and can't loop.

## Acceptance criteria

- AC1 Allowlist: a caller→callee hop runs only when the callee is listed in the caller's registry `callees`. Any other hop (unlisted pair, unknown agent, self-call, cross-clinic initiator, forged hop context) is refused in code before anything is sent, and the refusal is audited (`agent.handoff_refused`, closed-vocabulary reason, no content).
- AC2 Depth and cycles: the maximum depth is 2 (route or workflow → agent is depth 1; agent → agent is depth 2). A depth-3 hop is refused. A cycle (the callee already on the current chain, e.g. A→B→A) is refused even when every pair is allowed.
- AC3 Hop log and tree: every hop's rows in `agent_messages` carry `parentMessageId` and `depth`. A hop's request row names the calling hop's request row as parent (null at depth 1); its response, validation and error rows name their own request row. Both rows are inside the hash chain. The MA-12 conversation viewer renders the hop tree (indented by depth, with the parent message id). Legacy rows (written before this story, no parent or depth) keep their stored hashes, verify unchanged and render as top-level.
- AC4 Attribution and permission: the trusted human (or service) initiator and the run id are copied by code into every hop. A callee cannot replace them. A hop is refused when the original initiator may not use the callee (staff role not in the callee's `roles`; a service initiator may use only event-triggered agents; anonymous only for local development without a clinic identity). So a callee never acts with more permission than the original initiator.
- AC5 Timeouts and budget: each hop has its own timeout (the callee's registry `timeoutMs`, or the specialist default), capped by the time remaining on the run. The whole chain shares one run budget: the root agent's registry budget (tool calls, tokens, cost) and its timeout as the whole-run deadline. A hop that times out or exceeds the budget is logged as an error row on that hop and fails safely, and the caller gets no partial result. A hop is refused (`budget_exhausted`) when the run has no time or budget left.

Out of scope: parallel fan-out to several callees; usage/cost accounting and admin summaries (#59 MA-17 owns those; this story reuses `lib/agents/budget.js`).

## Clarifications (resolved)

1. Which pairs ship? None. Today no agent has a hand-off tool: specialists run with no tools at all (`lib/agents/specialistSession.js`), and Rx is reached only by the deterministic Ask Rx route (MA-24). The issue's example (summary → Rx) would be refused by AC4 anyway, because event-triggered work is initiated by the `agent-workflow` service and Rx allows only veterinarians. Shipped `callees` stay empty, so production behavior is unchanged. Enforcement is in code and active for any future pair. Tests use a fixture registry (the `loadAgentRegistry({ agentHome })` seam from #55) that declares pairs.
2. Where do hops start? A root hop starts at a code participant ("ask-rx" route or "workflow" job worker) at depth 0, and the first agent runs at depth 1. Only the hand-off engine creates hop contexts. They are frozen, and a context the engine did not issue is refused (`invalid`), so a model or callee cannot forge depth, chain, initiator or run id.
3. What is the run's budget? The root (depth 1) agent's registry budget and timeout. Callee registry budgets still apply inside their own sessions. The chain meter is shared and is checked before every hop and after each hop's run. #59 will add accounting on top.
4. How do the existing paths record hops? The Ask Rx consult and the workflow draft rows are depth-1 hops: the request row has a null parent, and the later rows of the same hop name it. The job worker passes a `handoff(callee, content)` function and an abort `signal` to `runModel`. The default specialist runner never calls `handoff` (it has no tools), and it honors the signal.
5. What does an audited refusal look like? Each refusal writes one `agent.handoff_refused` audit event (outcome `denied`). Its metadata holds fromAgent, toAgent, reason and depth (codes and counts only, no content), and it carries the run id and initiator. No `agent_messages` row is written, because nothing was sent.
6. How does storage change? Two nullable columns are added to `agent_messages` (`parent_message_id`, `depth`) on SQLite (additive ALTER on open), PostgreSQL (new migration 008; 007 is reserved for #180/#253 chat transcripts) and the retained-table archive allowlist. The archive verifier accepts both the legacy 12-column record and the new 14-column record, so batches archived earlier keep verifying. The canonical hash includes the two fields only when either is set, so legacy hashes are unchanged.

## Edge cases

Unknown caller or callee; self-call; replayed or forged parent context; missing initiator; cross-clinic initiator; malformed depth; a timeout racing a late response (the late result is discarded and the error row wins); an exception after the request row is written (an error row is written, and if that also fails the hop fails closed with no result); legacy rows with no parent or depth.

## Test levels (constitution III)

- Unit (`test/agent-handoff-unit.test.js`): pair allow/deny, depth 0/1/2/3, cycle and self-call, permission intersection, envelope immutability and forgery, deterministic timeout/budget decisions, legacy-compatible hash (AC1, AC2, AC4, AC5, AC3 hashing).
- Integration (`test/agent-handoff-integration.test.js`): the hand-off engine over a real SQLite store. It checks the persisted parent/child chain, depth, initiator and run id, the refusal audit, a controlled callee timeout and a run-budget boundary, chain verification and archive record projection/verification for legacy and new rows (AC1–AC5).
- End-to-end (`test/agent-handoff-e2e.test.js`): staff sign-in over HTTP, the real job worker and SQLite, and a fixture registry with pairs. A visit close drives a supported two-hop draft that is queued for staff. A cycle, depth-3 and unlisted pair attempt are visibly refused. A slow callee hop times out and is recorded. The admin conversation API returns the hop tree, a non-admin is denied, and the viewer UI test renders the tree indent (AC1–AC5).
