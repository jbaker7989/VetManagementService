# #214 HA-10: AI features at 99.99% through model provider failover

**Issue:** [#214](https://github.com/jbaker7989/VetManagementService/issues/214) · **Round:** 11 (Claude A) · **Points:** 8
**Contracts:** K1 (provider pool) and K2 (eval-gated eligibility) of `plan-dev-round-11.md`. K3 (all-down behaviour of jobs and the UI banner) is #185.

## Story
As a clinic, I want chat, intake, Ask Rx and the draft agents to keep working when one model provider or region fails, so that the AI features meet the same 99.99% target as the rest of the service.

## Acceptance criteria
- **AC1 Two providers and failover.** `VET_AGENT_MODELS` configures an ordered `provider/id` list (unset: the existing `VET_AGENT_PROVIDER`/`VET_AGENT_MODEL` pair is a one-item list). A model request that fails with a timeout, a 5xx, a 429 or a connection error fails over to the next candidate within the request's time budget. A 4xx validation error or a model refusal does not fail over. A failover inside a chat turn restarts the turn on the next model (the half-finished stream is not continued), and never after a write tool ran in that attempt.
- **AC2 Eval gating.** A model is eligible for an agent only with a recorded, passing, live report for that agent's suite and that exact `{ provider, id }`, bound to the current behaviour digest: `rx` uses the #156 report rule; `clinical` uses a new `recordClinicalReport` (capture and safety at thresholds, suite hash, case ids, behaviour digest), recorded only by `npm run eval:record -- --suite clinical|rx <report>`, never over HTTP. An unevaluated model is never selected, not even as a failover. An `evalSuite: "none"` agent uses only the first configured model and never fails over. In production the clinic and intake agents serve only from eligible models; development may use an unevaluated first model and logs a warning.
- **AC3 Provider health.** A per-provider circuit breaker opens after 5 consecutive failures, or when more than 50% of at least 10 calls fail within 60 s. While open the provider is skipped; it is retried as half-open (one trial call) after a backoff of 15 s doubling to 5 minutes, and closes when the trial succeeds.
- **AC4 All providers down.** When no candidate can serve, the pool throws `ProviderUnavailableError` (code `PROVIDER_UNAVAILABLE`, `expose: true`, in `PUBLIC_CODES`) with "The assistant is unavailable right now; nothing was sent to a model.", which chat, intake and Ask Rx show. Approvals and deterministic screens keep working. `status()` reports `{ providers: [{ provider, state, since, reason }], available }`, value-free, with reason `not_evaluated` when a production model lacks its report. (Draft-job deferral and the banner are #185.)
- **AC5 Visibility.** Each failover logs `provider`, `toProvider` and a reason code, with no patient data. An all-down episode logs once and writes one `agent_providers_down` (critical) row to the alert outbox (OBS-03, #188, pages later). The run's audit metadata records which provider and model served the turn (ids only).
- **AC6 Tests.** Unit, integration and end-to-end tests inject provider outages (stub provider servers on 127.0.0.1, no paid calls) and prove failover, eval gating and all-down behaviour. The Docker image starts with `VET_AGENT_MODELS` set and `/health` stays ready when a provider is down.
- **AC7 Configuration and docs.** `OPENAI_API_KEY` is handed to the runtime for the `openai` provider as `OPENROUTER_API_KEY` is for `openrouter`; both are in `.env.example` with no values. The runbook documents configuration, the K2 upgrade step and adding a provider; the HA-01 ADR's HA-10 row is marked delivered.

## Clarifications (recorded decisions)
- `candidates(agentId)` and `status()` are async: eligibility reads recorded reports from the clinic store (cached for 30 s per model). #185 was told.
- "Timeout" for a streamed turn is a **stall**: no model event for `VET_AGENT_STALL_TIMEOUT_MS` (default 30 000 ms) while no tool is executing. A tool waiting for staff approval never counts. Agents with a registry `timeoutMs` (Rx, specialists) also stop trying further candidates once that budget is spent.
- 401/403 (authentication) are 4xx and do not fail over, as K1 lists; they surface as the existing model-failed message.
- pi's own transient auto-retry is turned off for sessions that can fail over, so a failing provider is left quickly; a single-model deployment keeps it.
- Rx eligibility needs both the existing clinic switch (#49/#156, unchanged) and, per model, that model's own passing Rx report.

## Out of scope
- Draft-job deferral, the `/api/agents/status` route, the banner and the NDJSON error code (#185, K3).
- Paging on the alert (OBS-03, #188). Live evaluation runs against OpenRouter or OpenAI (owner step after merge).
