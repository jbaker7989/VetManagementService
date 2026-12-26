# #231 Implementation plan

## Summary
Give every admitted provider call an attempt token, and let only that token settle it. The breaker advances a **generation** counter on every state change (closed → open → half-open → closed or open). A token remembers the generation and whether it is the half-open trial. A completion counts only if its token is the pending trial, or a closed attempt of the current closed generation. Everything else is stale: the caller keeps its own result or error, and the breaker is unchanged.

## Files
- `lib/agents/providerPool.js` (owned): `createBreaker` and its use in `run()`.
- `lib/agents/failoverSession.js`: **no change needed**. It never touches a breaker; it only throws `ProviderAttemptError`s that `run()` classifies.
- Tests: the three new `test/breaker-trial-identity-*.test.js` files; `test/ha10-provider-pool-unit.test.js` updated to the token call shape; `test/helpers/stubProvider.js` gains a `gate` mode (hold one request until the test releases it).

## Decisions
- **D1 Token shape (AC1).** `acquire()` returns `Object.freeze({ generation, trial })`, or `null` when refused. The breaker records each issued token in a private `WeakMap`. `success(token)`, `failure(token, why)` and `release(token)` throw a `TypeError` for anything `acquire()` did not issue on *that* breaker. That covers a missing argument, `true`, a reason string in the old `failure(why)` position, a look-alike object or another breaker's token. A caller that forgets the token fails on its first call; it can't silently settle someone else's trial. The token is frozen, so it can't be edited into a trial. Each method returns `true` only when it changed or counted something.
- **D2 Closed-generation failures (plan AC2 decision).** A failure counts toward the consecutive and rate window only when the circuit is still in the closed generation that admitted it. A failure from a request admitted before the circuit last opened never counts, even after the circuit has recovered. Its evidence predates the successful trial that proved recovery. Counting it could reopen a just-recovered provider with failures from the outage already accounted for. A late success from an earlier generation is likewise ignored, so it can't reset the consecutive count. A slow request that fails within its own closed generation counts as before. Tested by `#231 unit decision D2`.
- **D3 Reuse.** A token settles once. Later calls return `false` and change nothing. One closed attempt is one data point, however often it is reported. They don't throw: `run()` calls `release` or `success` in its `catch` path, and a throw there would replace the caller's own error.
- **D4 HA-09 episode flag.** `run()` sets `down = false` only when `breaker.success(token)` returns `true`. Before the fix, any late success ended the all-down episode, even one from a request admitted before the outage. While every provider was still down, the next call then wrote a second `agent_providers_down` alert. This keeps "one alert per episode" (HA-09) under overlap.
- **D5 Snapshot.** `snapshot()` also reports `generation`, for tests and diagnostics. `status()` and `/api/agents/status` pick their fields explicitly, so the HTTP response is unchanged.
- **D6 Digests.** The clinical and Rx behaviour digests don't hash the pool, so no new eval report is needed. Values are in converge.md.

## Behaviour table

| Token | Circuit now | `success` | `failure` | `release` |
| --- | --- | --- | --- | --- |
| pending trial (its own) | half-open | close, reset backoff | double backoff (max 5 min), reopen | reopen, due now |
| closed, same generation | closed | reset consecutive, record ok | count; may open | spent, no-op |
| closed, earlier generation | any | ignored | ignored (D2) | ignored |
| earlier trial or already settled | any | ignored | ignored | ignored |

## Test design
- **Unit (fake clock):** a pending second trial, with the backoff already doubled once so that a reset would show, plus a slow closed-generation token. Stale success, failure and release each leave it half-open: no second trial, and the backoff unchanged, measured as the wait until the next trial. Also covered: the trial's own outcome, release then reuse, single use, missing or foreign tokens, a generation 2 trial with generation 1 completions, 20 overlapping attempts, trial timeouts doubling to the cap, and D2.
- **Integration (real pool, barriers):** the reported race through `run()`. Stale success, stale failure (the caller fails over and gets its own result) and stale non-verdict error (the caller gets its own error). One trial only, and other calls fail over. Single provider: unavailable during the trial, and no second outage alert after a stale success. Production with an unevaluated alternate: never used.
- **End-to-end (server.js, two stub providers):** overlapping `/api/chat` turns in separate staff sessions. A held primary request, five 503s open the circuit, then the real 15 s backoff, then a held trial. The late answer reaches its own caller. Three more requests all get the failover model and the primary sees no extra request. The trial's success resumes primary service.
