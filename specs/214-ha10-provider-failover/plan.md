# Plan: #214 HA-10 provider failover with eval gating

## Design
- **`lib/agentModel.js`:** `configuredModels(env)` parses `VET_AGENT_MODELS` (ordered, unique, `provider/id`, the first slash splits; a malformed entry stops startup) or falls back to the pair. `configuredModel(env)` is the first entry, so every existing caller (Rx enablement, eval CLI, autonomous switch) reads the primary. `applyModel()` hands `OPENROUTER_API_KEY` / `OPENAI_API_KEY` to the runtime for their provider.
- **`lib/agents/providerPool.js` (K1, new):** `createProviderPool({ env, store, now, diagnostics, eligibility, alerts, clinicId, mode })` with `candidates()`, `run()` and `status()`, a per-provider breaker (`createBreaker`), `classifyProviderFailure()` and `ProviderUnavailableError`. Eligibility (K2) is per suite: `clinical` from `lib/eval/clinicalReport.js`, `rx` from `lib/rx/enablement.js` `isEligible`, cached 30 s.
- **`lib/agents/failoverSession.js` (new):** `installFailover(session, { pool, agentId })` replaces `session.prompt` with a pool run. Each attempt restores the pre-turn message history, sets the candidate model, watches for a stall and the final stop reason, and classifies a provider error. A write tool in the attempt makes the failure final (no second proposal). `session.servedModel` records the model that served.
- **Wiring (model selection only):** `lib/agentSession.js` builds the pool and installs it on chat and intake sessions, passes it to the Rx agent and the specialist runner. `lib/rxAgent.js` installs it on each consultation session (and resets its sticky model-failed flag when a new assistant message starts, so a failed-over attempt does not fail the consultation). `lib/agents/specialistSession.js` installs it (first model only, as the registry says `none`).
- **`server.js` (wiring only):** `runTurn` records `provider` and `model` of the served model on the run end, and reason `provider_unavailable` when all are down.
- **Clinical reports (K2):** `lib/eval/clinicalReport.js` (new): behaviour digest, suite digest, report hash, compact evidence, `recordClinicalReport`, `createClinicalEligibility`. `scripts/eval.js` adds `suite`, `id`, `suiteSha256`, `behaviorSha256`, `sha256` to live clinical reports only (replay output unchanged). `scripts/eval-record.js` (new, `npm run eval:record`) records a clinical or Rx report file into the operator-selected clinic store.
- **Audit and alerts:** `lib/auditEvents.js` allows `provider` and `model` (pattern-checked ids) and reasons `provider_unavailable`, `not_evaluated`; `lib/workflowAudit.js` passes them through `endRun`; `lib/archive/alerts.js` gains `agent_providers_down` (critical).

## Files (coordinator-approved extras marked *)
`lib/agents/providerPool.js` (new), `lib/agents/failoverSession.js` (new), `lib/eval/clinicalReport.js` (new), `lib/eval/rxSession.js`, `lib/eval/worker.js`, `scripts/eval-record.js` (new), `package.json`, `lib/agentModel.js`, `lib/agentSession.js`, `lib/rxAgent.js`, `lib/agents/specialistSession.js`, `lib/publicError.js`, `server.js`, `.env.example`, `docs/devops/production-runbook.md`, `docs/devops/adr-ha-01-consistency-and-availability.md`, `scripts/eval.js`*, `lib/rx/enablement.js`*, `lib/auditEvents.js`*, `lib/workflowAudit.js`*, `lib/archive/alerts.js`*, tests and `test/helpers/stubProvider.js`, `test/helpers/clinicalReportFixture.js`.

## Tests (constitution III)
- Unit: `test/ha10-provider-pool-unit.test.js`.
- Integration: `test/ha10-provider-failover-integration.test.js` (real pi sessions against stub provider servers; real Rx agent, enablement and store).
- End-to-end: `test/ha10-provider-failover-e2e.test.js` (real `server.js`, two stub providers, the `eval:record` CLI).
- Docker: `test/docker/ha10-providers.docker.test.js`.

## Risks
- Restarting a turn re-sends the conversation to the second provider and can give a different answer; safe because nothing is saved before approval and the served model is recorded.
- Partial text of a failed attempt may already be on the staff screen; the UI then shows the restarted answer after it (no UI change in this item).
