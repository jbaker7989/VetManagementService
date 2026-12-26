# #231 Tasks

- [x] T1 Read the constitution, AGENTS.md, the round 15 plan (#231 section and "Workflow and handoff") and `gh issue view 231`.
- [x] T2 Record behaviour digests before the change (clinical `a721937e…`, Rx `d5f7e00e…`).
- [x] T3 Write spec.md, clarify.md and plan.md (D1–D6).
- [x] T4 **Unit test** `test/breaker-trial-identity-unit.test.js` (AC1, AC2, AC3, D2): stale success, failure and release during a pending trial, and the edge cases.
- [x] T5 **Integration test** `test/breaker-trial-identity-integration.test.js` (AC1–AC3, HA-09, HA-10): overlapping `run()` calls with barriers.
- [x] T6 **End-to-end test** `test/breaker-trial-identity-e2e.test.js` (AC1–AC3): overlapping HTTP clinic requests against stub providers; `gate` mode added to `test/helpers/stubProvider.js`.
- [x] T7 Run the new tests against unchanged code → `evidence/red.log` (16/16 fail; e2e and integration fail at the reported race).
- [x] T8 Implement tokens and generations in `createBreaker`; pass tokens in `run()`; only a counted success ends an all-down episode.
- [x] T9 Update `test/ha10-provider-pool-unit.test.js` to the token call shape (assertions unchanged).
- [x] T10 Green: new tests 16/16 → `evidence/green.log`; HA-09, HA-10 and OBS-01 regression; full `npm test` without PostgreSQL, and twice with a disposable PostgreSQL 16 (once under CPU load); `git diff --check`.
- [x] T11 Record digests after (unchanged) and write converge.md.
- [x] T12 Commit on `r15/231-breaker-trial-identity`.

## AC-to-test matrix

| AC | Unit (`breaker-trial-identity-unit`) | Integration (`breaker-trial-identity-integration`) | End-to-end (`breaker-trial-identity-e2e`) |
| --- | --- | --- | --- |
| AC1 | stale success / stale failure / stale release while pending; own release frees it, token spent; token settles once; missing or foreign token throws | late success leaves trial pending; late release does not free the trial | late primary response cannot admit another trial early |
| AC2 | stale success / failure / release (backoff unchanged); generation 1 cannot settle generation 2; many overlapping attempts; decision D2 | late failure fails over for its caller only; late success: caller gets own result; late error: caller gets own error | late answer reaches its own caller; state stays half-open |
| AC3 | trial timeout keeps doubling to 5 min; trial's own success or failure settles | other calls fail over during the trial; unavailable with no alternate; one alert per episode (HA-09); unevaluated alternate never used (HA-10); trial failure doubles to 30 s | staff get the failover model during the trial; the trial's success resumes the primary |
