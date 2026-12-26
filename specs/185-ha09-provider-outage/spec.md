# Spec: #185 HA-09: agent work pauses and resumes during a provider outage

**Issue:** jbaker7989/VetManagementService#185 · **Round:** 11 (`plan-dev-round-11.md`, branch `r11/plan`, 90b8477) · **Points:** 5
**Branch:** `r11/185-ha09-provider-outage` from `origin/main` (16d0db9)
**Contracts:** K1 (provider pool, owned by #214, consumed here through a stub), K2 (eval-gated eligibility, #214), K3 (all-down behaviour, owned here)

## Story
As a clinic, I want agent work to pause and resume cleanly when the model provider is down, instead of failing permanently after a few minutes.

## Acceptance criteria

**AC1: the circuit breaker, and what happens when every breaker is open.**
- #214's per-provider breaker (K1) does the opening and closing. #185 handles the state where no provider can serve.
- Chat and text intake catch `ProviderUnavailableError` (code `PROVIDER_UNAVAILABLE`, `expose: true`). They send an NDJSON `{ type: "error", message, code: "PROVIDER_UNAVAILABLE" }` with the message "The assistant is unavailable right now; nothing was sent to a model."
- Ask Rx returns 503 `{ error, code: "PROVIDER_UNAVAILABLE" }` with the same message.
- Every other failure keeps the generic error text, with no code.
- Each outage is audited as `agent.provider_unavailable`: outcome `failure`, metadata `{ source, reason: "provider_unavailable" }` only.
- `GET /api/agents/status` is for any signed-in staff member and is value-free.
  - It returns `{ available, providers: [{ provider, state, since }] }`.
  - Administrators also get each provider's `reason` code; other staff don't.
  - No model ids are returned, and it's listed in `ROUTE_INVENTORY`.
  - With no pool configured, it reports `{ available: true, providers: [] }`.
- The clinic page shows a non-blocking banner (`role="status"`) while the status reports `available: false`, and clears it when the status reports `available: true`.
- Deterministic screens and approvals don't change.

**AC2: draft jobs are deferred, not failed, and resume within the 24-hour staleness limit.**
- When no provider can serve a draft agent, its job moves to a new `deferred` state:
  - when the pool's `candidates(agentId)` is empty before any model call;
  - or when the model call itself throws `PROVIDER_UNAVAILABLE`.
- A deferral never counts toward the 3 attempts: the claim's attempt is given back.
- The deferral time is the finishing transaction's time (`t.now()`, the database clock on PostgreSQL).
- A deferred job resumes when `candidates()` is non-empty again, checked on the job worker's existing interval.
  - A deferral found by the model call itself is re-checked after 15 s, so it never spins.
- A deferred job still goes stale:
  - at 24 hours from when it was queued, even while providers are still down;
  - when its agent's source fields on the visit change while it waits. It's closed as `skipped`, reason `source_changed`.
- A stale job is never run late.
- The first deferral is audited as `agent.job_deferred`: outcome `failure`, metadata `{ source: "workflow", fromAgent, attempt, reason: "provider_unavailable" }`, value-free.
- Both storage adapters and the storage contract suite cover the deferred state. It's JSON data in the existing `agent_jobs` durable-state table, so no schema change is needed.

**AC3: an optional secondary provider is used only for an agent with its own passing evaluation report.**
- This is delivered by #214 (K1/K2); #185 adds no second mechanism.
- #185 adds a test, run at integration against the real pool, showing that a draft agent with `evalSuite: "none"` never uses the secondary. It defers instead.

## Out of scope
- The pool, the breaker and eligibility: #214.
- The full outage contract and fault injection: #184.
- Run budgets and cost: #59.
