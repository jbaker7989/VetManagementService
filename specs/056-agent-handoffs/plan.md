# Implementation plan: #56 MA-14

## Modules inspected

- `lib/agents/registry.js` (#55): strict definitions with `callees` (already validated as registered ids), `roles`, `triggers`, `timeoutMs`, `budget`. A fixture `agentHome` seam exists.
- `lib/agentMessages.js` + `lib/store.js#appendAgentMessage`: validated, hash-chained, append-only rows committed with an `agent.message` audit event.
- `lib/storage/sqliteAuthority.js`, `lib/storage/postgresAuthority.js`, `lib/storage/migrations/pg/*`, `lib/storage/tables.js`, `lib/storage/retainedTables.js`, `lib/archive/{authorityRetainedSource,retainedRecords,verify}.js`: every place that stores, copies, archives or re-hashes an agent message row.
- `lib/rxAgent.js` (Ask Rx → rx-recommendation) and `lib/agents/jobs.js` (workflow → specialist), plus `lib/agents/specialistSession.js` (`runSpecialistModel`) and `lib/agents/budget.js`.
- `lib/auditEvents.js`: closed metadata vocabularies; the clinic binding check for actor and initiator.
- `public/app.js` conversation viewer (`openConversation`) and `public/styles.css`.

## Design

1. New `lib/agents/handoff.js`:
   - `MAX_HANDOFF_DEPTH = 2`; `HANDOFF_REASONS`.
   - Pure `initiatorMayUse(initiator, definition, { clinicId })` and `authorizeHandoff({ registry, envelope, callee, clinicId })` → `{ ok, reason, depth }`.
   - Pure `hopTimeoutMs({ definition, deadline, now })` and `budgetDecision(meter, deadline, now)`.
   - `createHandoffs({ store, registry, executor, clinicId, now })` → `root({ caller, agentId, runId, conversationId, initiator })` issues a frozen depth-0 envelope that holds the run deadline and the shared chain meter, from the root agent's registry entry. `hop(envelope, { callee, content, run })` authorizes the hop (refusal → audited, `HandoffRefused`), logs the request row (parent and depth), runs `run({ envelope: child, signal, meter, handoff })` under the per-hop timeout, then logs the response (or error) row with parent = request row. Envelopes not issued by this engine (WeakSet) are refused.
2. `lib/agentMessages.js`: validate optional `parentMessageId` (token) and `depth` (integer 1..2, both or neither, parent null only at depth 1). The canonical hash covers them only when set.
3. Storage: nullable `parent_message_id`, `depth` columns. SQLite gets an additive `ALTER TABLE` when the columns are missing. `agent_message_schema_version` stays 1, because a bump would make the SQLite→PostgreSQL migration refuse targets as older, and the PostgreSQL side gets the same columns from migration 008. PostgreSQL gets migration `008-agent-hops.sql` (007 is #180/#253's `007-chat-transcripts.sql`). Insert and list mappers, `tables.js` columns, retained columns and the archive record projection carry both fields. The archive verifier and record allowlist accept the legacy column set.
4. `lib/agents/jobs.js`: draft rows become depth-1 hops through the engine. `runModel` receives `{ handoff, signal, meter }`, and a nested hop runs the callee through the same `runModel`. A `registry` option (default `agentRegistry`) is the fixture seam. `runSpecialistModel` honors `signal` and feeds an optional chain `meter`.
5. `lib/rxAgent.js`: Ask Rx rows become a depth-1 hop (request parent null, later rows parent = first request id) without changing content or order.
6. `lib/auditEvents.js`: reasons `pair_not_allowed`, `depth_exceeded`, `cycle`, `unknown_agent`, `initiator_not_permitted`, `budget_exhausted` (`timeout`, `invalid`, `clinic_mismatch` already exist); count key `depth`.
7. Viewer: each message article gets `data-depth`, an indent and a "Hop depth N · parent <id>" line. Legacy rows show no hop line.

## Checklist (spec quality)

- [x] Every AC has a mapped unit, integration and E2E assertion (tasks.md).
- [x] Fail closed: unknown agents, forged envelopes, missing initiator and log write failures stop the hop with no result.
- [x] Tenant boundary: the initiator's clinic must equal the bound clinic, and the audit layer also rejects mismatches.
- [x] No model or prompt content goes into audit metadata; refusals log codes only.
- [x] Human approval boundary is unchanged: callee output only reaches the caller, and drafts still go to the approval queue.
- [x] Legacy data: old rows hash, verify, archive and render unchanged.
- [x] No new dependency, route or environment variable. Shipped registry pairs are unchanged (empty).
- [x] #59 overlap avoided: reuses `createBudgetMeter`, no usage persistence.

## Analyze (consistency)

The spec, plan and tasks agree on file list, reason vocabulary, depth semantics (route/workflow = 0, first agent = 1) and the hash compatibility rule. Risk: other tests may assert exact agent-message row shapes. The full suite run will show this. Any shape change is additive (two fields).
