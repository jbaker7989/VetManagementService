# #231 A breaker's half-open trial is settled only by its own attempt

**Issue:** [#231](https://github.com/jbaker7989/VetManagementService/issues/231) · **Round:** 15 · **Points:** 3 · **Branch:** `r15/231-breaker-trial-identity`
**Follows:** #214 (HA-10 provider failover, K1/K2) and #185 (HA-09 provider outage, K3).

## Story
As an operator, I want a provider circuit to stay half-open until its designated trial finishes so that recovery admits only one trial at a time.

## Problem
In `createBreaker` (`lib/agents/providerPool.js`), `success()`, `failure()` and `release()` acted on the breaker's current state with no attempt identity. A request admitted while the circuit was closed could finish after the circuit opened and a half-open trial began. Its late success closed the circuit, and its late failure or release changed the backoff or freed the trial, before the real trial resolved.

## Acceptance criteria (verbatim from the issue)
- **AC1.** Only the attempt admitted as the current half-open trial may close, reopen or release that trial.
- **AC2.** Completions from an older breaker generation cannot alter a newer trial or reset its backoff. The original caller still receives its own result or error.
- **AC3.** While the actual trial is pending, requests use normal alternate-provider or unavailable behavior. The trial's own success resumes service, and its failure preserves the published backoff rules.

## Plan refinements (plan-dev-round-15.md, "#231")
- **AC1:** `acquire()` returns a token (an attempt or generation identity); `success`, `failure` and `release` take it. The token is designed so that existing callers cannot forget it silently.
- **AC2:** decide and test whether an older-generation failure while closed still counts toward the failure window. A stale completion must never close an open or half-open circuit.
- **AC3:** HA-09 and HA-10 behaviour is unchanged, including one outage alert per episode and eval-gated eligibility.

## Required automated tests
- **Unit:** a fake-clock breaker test covers stale success, stale failure and stale release while the active half-open trial is pending.
- **Integration:** overlap two pool calls and a trial using explicit barriers. Verify one trial, unchanged breaker state after the old completion, and normal fallback.
- **End-to-end:** overlapping HTTP clinic requests against local fake providers. A late response cannot admit another trial early.

## Out of scope
- Breaker thresholds, backoff values, failover classification and the status route's response shape (unchanged).
- Persisting breaker state across processes. It stays a per-process availability hint.
