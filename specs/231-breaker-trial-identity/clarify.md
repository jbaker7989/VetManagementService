# #231 Clarification record

Spec Kit clarify pass. Questions answered from the issue, the round 15 plan and the code; none needed the coordinator.

| # | Question | Answer | Source |
| --- | --- | --- | --- |
| Q1 | What is the token: a number, a boolean or an object? | A frozen object `{ generation, trial }` that the breaker issues and records in a private `WeakMap`. Settle methods throw a `TypeError` for anything else, so a forgotten or forged token fails loudly. | Plan AC1 ("existing callers can't forget it silently"); D1 |
| Q2 | Does a late failure from a closed generation still count toward the failure window? | Only while the circuit is still in the same closed generation, the one that admitted it. Once the circuit has opened, a completion from before the opening never counts, including after recovery. | Plan AC2 ("decide this and test it"); D2 |
| Q3 | What happens when a token is used twice? | The first use settles it. Later uses return `false` and change nothing. They don't throw, because the pool's `catch` path must not replace the caller's own error. | Plan "Edge cases" (the token used twice); D3 |
| Q4 | What does `acquire()` return when refused? | `null`, which is falsy, so `if (!token) continue` reads as before. | D1 |
| Q5 | Does a stale success end an all-down episode, the HA-09 `down` flag? | No. Only a success the breaker accepted ends it, or a stale success during an outage would re-arm the outage alert. That would break "one alert per episode". | Plan AC3 (HA-09 unchanged); D4 |
| Q6 | Does a late non-verdict error (`release`) from an older attempt free the trial? | No. Only the trial's own release frees it, and the old caller still receives its own error. | Issue AC1 |
| Q7 | Do the clinical or Rx behaviour digests change? | No. Neither hashes `lib/agents/providerPool.js` (`clinicalBehaviorFiles()`, `lib/rx/behavior.js` FILES). Values are recorded in converge.md. | Code |
