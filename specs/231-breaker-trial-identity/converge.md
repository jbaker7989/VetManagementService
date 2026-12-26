# #231 Converge

Checked against spec.md (AC1–AC3, verbatim from the issue), plan.md (D1–D6) and tasks.md. Branch `r15/231-breaker-trial-identity`, based on `r15/plan` a27606f.

## Acceptance criteria

| AC | Result | Implementation | Evidence |
| --- | --- | --- | --- |
| AC1 Only the current trial's attempt settles it | Met | `settle()` in `createBreaker`: a trial token counts only if it is the pending `trial` and the state is half-open; the token is required (D1) | unit: stale success / failure / release, own release, single use, missing or foreign token; integration: late success, late release; e2e |
| AC2 Older generations cannot alter a newer trial or its backoff; callers keep their own result or error | Met | generation advances on every `move()`; closed tokens count only in their own closed generation (D2); `run()` still returns or throws the attempt's own outcome | unit: generation 1 vs 2, overlapping attempts, D2; integration: late failure fails over for its caller, late error rejects its caller; e2e: late answer reaches its caller |
| AC3 Normal fallback or unavailable during the trial; the trial's outcome follows the published rules | Met | `acquire()` returns `null` while half-open, so `run()` skips to the next eligible model, or to `allDown`; thresholds and backoff unchanged; a stale success does not end an all-down episode (D4) | unit: timeout doubling to 300 s; integration: fallback, unavailable, one alert, eval gating, 30 s after a failed trial; e2e: failover during the trial, primary resumes after it |

`lib/agents/failoverSession.js` needed no change. The existing HA-10 breaker assertions are unchanged in meaning; only the call shape changed (token argument, `null` instead of `false`).

## Red to green
- `evidence/red.log`: the new tests against unchanged code. 16 tests, 0 pass, 16 fail. E2E and integration fail at the reported race: `'closed' !== 'half-open'` after the late success, `'open' !== 'half-open'` after the late failure or release, and a second outage alert (`2 !== 1`). The unit tests also fail on the missing token API.
- `evidence/green.log`: the same command after the fix. 16 tests, 16 pass, 0 fail, 0 skipped. Full-suite summaries are appended.

## Commands and counts

| Command | Tests | Pass | Fail | Skipped |
| --- | --- | --- | --- | --- |
| `node --test test/breaker-trial-identity-{unit,integration,e2e}.test.js` (red, before the fix) | 16 | 0 | 16 | 0 |
| same (green; repeated 3 more times, all 16/16) | 16 | 16 | 0 | 0 |
| `node --test test/ha10-*.test.js test/ha09-*.test.js test/obs01-metrics-integration.test.js` | 50 | 45 | 0 | 5 (PostgreSQL only) |
| `env -u VET_PG_TEST_URL npm test` | 1603 | 1565 | 0 | 38 |
| `VET_PG_TEST_URL=<disposable postgres:16> npm test`, run 1 | 1690 | 1690 | 0 | 0 |
| same, run 2, under 10 × `yes` CPU load | 1690 | 1690 | 0 | 0 |
| `git diff --check` | – | clean | – | – |

PostgreSQL was a throwaway `postgres:16` container on a random 127.0.0.1 port. Its password came from `openssl rand -hex 16`, was passed only through `VET_PG_TEST_URL` and was never written to the repository. The container was removed afterwards. No fixture that drops databases was added.

## Behaviour digests

| Digest | Before (a27606f) | After |
| --- | --- | --- |
| Clinical (`clinicalBehaviorDigest()`) | `a721937eb76214e7efa9fc2f4d0e50d75ee7723ec7b833fc4419cf8e998b02fe` | unchanged |
| Rx (`rxBehaviorDigest()`) | `d5f7e00e2a1740eb7838fcf16af80f8d00dfeeb1ae954444b9f9bd7237970b37` | unchanged |

Neither digest hashes `lib/agents/providerPool.js`, so no new eval report is needed for this story.

## Not run here (validator's integrated checks)
`npm run test:docker` (includes `test/docker/ha10-providers.docker.test.js`, which uses the server, not `createBreaker`), `npm run test:browser`, `npm run test:archive`, eval replays, `node scripts/audit-gate.js`, `actionlint`.

## Findings and notes
- **Fixed in scope (D4):** before this change, any late success set the pool's `down = false`, including one from a request admitted before the outage. With every provider still down, the next call wrote a second `agent_providers_down` alert for the same episode. This broke HA-09's once-per-episode rule under overlap. It is now covered by the integration test "with no alternate…".
- **Outside scope:** the server has no setting for breaker timings, because `lib/agentSession.js` builds the pool with defaults. The end-to-end test therefore waits through the real 15 s backoff, about 16 s in total. A test-only knob there would shorten it; that file is not owned by #231.
