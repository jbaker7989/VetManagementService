# Round 15 independent validation: #231, #233 and #73

**Validator:** Claude (Orca task `task_93a6837728aa`) · **Date:** 2026-12-26 · **Host:** Darwin arm64, Node v24.20.0
**Integration branch:** `r15/integration`, from `r15/plan` (a27606f)
**Validated head:** `1938a18` (the three merges). This record is committed on top of it and changes no code.

## Verdict

| Story | Verdict | Why |
| --- | --- | --- |
| #231 Breaker trials belong to their own attempt | **Accept** | Every AC is met and tested at all three levels. Both mutations (a file revert and a semantic "ignore the token" mutation) turn the new tests red. A 400,000-step randomised probe found no invariant violation. Every breaker call site in `lib/` passes the token. |
| #233 Deterministic agent-workflow approval test | **Accept** | The old test fails under the delayed-observation preload and the new tests pass under it. 150 of 150 consecutive runs passed under 8 busy loops. One nit on the evidence wording (N3). |
| #73 Ask Rx missing patient codes | **Accept** | Every AC is met and tested. Each of seven semantic mutations turns at least one new test red. One docs nit (N1). |

No blocker or important findings. The three nits below don't block delivery.

## Merge record

```sh
git checkout -b r15/integration            # at r15/plan a27606f
git merge --no-ff r15/231-breaker-trial-identity       # d73d93d -> 3939ac5
git merge --no-ff r15/233-deterministic-approval-test  # 51f42e3 -> 950c5c4
git merge --no-ff r15/73-rx-missing-patient-codes      # dfb4eb2 -> 1938a18
```

All three merged cleanly with the `ort` strategy, so no conflicts needed resolving. #231 and #73 don't overlap: #231 touches `lib/agents/providerPool.js`, `test/helpers/stubProvider.js` and `test/ha10-provider-pool-unit.test.js`. #73 touches `lib/rxAgent.js`, `lib/auditEvents.js`, `server.js` and `public/rx.js`, and adds only new test files. #233 changes only test files and adds a new helper, `test/helpers/approvalRace.js`.

## Commands and counts (head 1938a18)

PostgreSQL was a throwaway `postgres:16` container (`r15val-pg`) on a random loopback port. Its password came from `openssl rand -hex 16` and was passed only in `VET_PG_TEST_URL`. It was never written to the repository, and the container was removed afterwards. "Load" means 8 `node -e 'for(;;){}'` busy loops running for the whole command.

| # | Command | Result | Tests | Pass | Fail | Skipped |
| ---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | `npm ci` | exit 0 | | | | |
| 2 | `npm test` (no `VET_PG_TEST_URL`) | exit 0 | 1623 | 1585 | 0 | 38 |
| 3 | `VET_PG_TEST_URL=… npm test` (unloaded) | exit 0 | 1710 | 1710 | 0 | 0 |
| 4 | `VET_PG_TEST_URL=… npm test` (under load) | exit 0 | 1710 | 1710 | 0 | 0 |
| 5 | `VET_PG_TEST_URL=… npm test` (under load, second run) | exit 0 | 1710 | 1710 | 0 | 0 |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | exit 0, PASS: capture 100.00%, safety 100.00%, 36 cases | | | | |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | exit 0, PASS: Rx 24 cases (citation fidelity 24/24, unsupported species 1/1, missing weight 3/3, expected drugs 18/18, required cautions 5/5, extra-label decline 1/1) | | | | |
| 8 | `QA_CHROME=… npm run test:browser` (first run) | **exit 1** | 62 | 61 | 1 | 0 |
| 9 | `QA_CHROME=… npm run test:browser` (runs 2 to 7) | exit 0, six times | 62 | 62 | 0 | 0 |
| 10 | `npm run test:docker` | exit 0 | 29 | 29 | 0 | 0 |
| 11 | `VET_PG_TEST_URL=… npm run test:archive` | exit 0 | 17 | 17 | 0 | 0 |
| 12 | `node scripts/audit-gate.js` | exit 0, no findings ("None.") | | | | |
| 13 | `git diff --check r15/plan...HEAD` | exit 0, no output | | | | |
| 14 | `actionlint` | exit 0, no output | | | | |

The first browser run failed in `#185 browser: an Ask Rx provider outage shows the outage message` (`test/browser/rx-outage.browser.test.js:55`). Headless Chrome's `--dump-dom` produced no output within the test's 22 s process timeout. The test isn't changed in this round. It passed alone three times on HEAD and once on `main` 0150ce7, and the suite passed 62/62 in six more full runs. See N2.

The no-PostgreSQL run's 38 skips are the PostgreSQL-only tests. They ran in rows 3 to 5.

## Behaviour digests

| Digest | `main` 0150ce7 | r15/integration 1938a18 | Changed |
| --- | --- | --- | --- |
| `clinicalBehaviorDigest()` | `a721937eb76214e7efa9fc2f4d0e50d75ee7723ec7b833fc4419cf8e998b02fe` | `a721937eb76214e7efa9fc2f4d0e50d75ee7723ec7b833fc4419cf8e998b02fe` | no |
| `rxBehaviorDigest()` | `d5f7e00e2a1740eb7838fcf16af80f8d00dfeeb1ae954444b9f9bd7237970b37` | `fd93002fea331af5bc3a978ae4d71d4e36b7ce7435fd17327e41b6510bd53c60` | yes, from #73's `lib/rxAgent.js` |

The values match the #73 developer's `digest-before.log` and `digest-after.log`. #231's pool isn't hashed, so the clinical digest is unchanged. The Rx change means the owner needs a new live Rx report, as the plan already says. One report after round 15 covers rounds 14 and 15. Both replays pass on the new code (rows 6 and 7).

## Mutation results

All mutations ran in a separate scratch worktree at 1938a18. Nothing from them was committed.

### #231 (`lib/agents/providerPool.js`)

| Mutation | New #231 tests | Red tests |
| --- | --- | --- |
| Whole file reverted to `r15/plan` | 16 of 16 red | all unit, integration and e2e tests (the API shape also changes) |
| Semantic: keep the token API but ignore identity (`settle` returns "trial" whenever half-open, and "current" whenever closed) | 12 of 16 red, plus 0 of 18 in `ha10-provider-pool-unit` | e2e; integration: late success, late failure, late release, unevaluated alternate; unit: stale success, stale failure, stale release, generation 2, 20 overlapping attempts, trial timeout, D2 |
| HA-09 episode (D4): `breaker.success(token); down = false;` unconditionally | 1 of 5 integration red | "with no alternate … a stale success does not re-arm the outage alert" |

The four tests that stay green under the semantic mutation check token hygiene: the trial's own release, single use, and missing or foreign tokens. That's expected, because the mutation keeps the WeakMap check.

### #233 (test-only)

The old test at `r15/plan` ran in a scratch copy. The preload was `specs/233-deterministic-approval-race/evidence/delay-observation.mjs` with `--test-name-pattern="approve-versus-expiry race"`.

| Run | `VET_DELAY_COUNT=1` (the issue's 400 ms delay) | `VET_DELAY_COUNT=all` |
| --- | --- | --- |
| Old test (150 ms window and 148 ms sleep) | **fail** (0 pass, 1 fail) | **fail** (0 pass, 1 fail) |
| New integration tests (`reject, cancellation and expiry` and `approve before expiry and expiry before approve`) | pass (2 of 2) | pass (2 of 2) |
| New e2e and unit files | pass (5 of 5) | pass (5 of 5) |

Without the preload, the old test passes (6 of 6 in its file). That shows the failure comes from the delayed observation. See N3 for a caveat about running the whole old file under the preload.

**Repeated run under load:** 150 consecutive `node --test` processes ran `test/agent-workflow-integration.test.js`, `test/approval-race-e2e.test.js` and `test/approval-race-clock-unit.test.js` under 8 busy loops. Each trial had 12 tests. **150 pass, 0 fail, first failure: none, 422 s.**

### #73 (semantic mutations; reverting `lib/rxAgent.js` whole only breaks the new constants' imports)

The new test files are `rx-missing-patient-unit`, `-integration` and `-e2e`, with 14 tests.

| Mutation | Red |
| --- | --- |
| Remove the `not_found` early return | 4 (unit missing patient; integration real store; consult's `not_found` maps to 404; run-end reason) |
| Remove the `species_missing` block | 5 (e2e; unit; integration real store; route 422 mapping; run-end reason) |
| Whitespace species no longer counts as missing (drop `.trim()`) | 3 (unit; integration real store; route 422 mapping) |
| Route maps `species_missing` to 502 instead of 422 | 3 (e2e; route mapping; run-end reason) |
| Run-end reason back to `agent_error` | 1 (run-end reason) |
| Remove the new codes from the `public/rx.js` `SERVER_TEXT_CODES` list | 1 (unit, UI) |
| Remove `species_missing` and `invalid_species` from `METADATA_REASONS` | 5 (e2e; route 422; invalid species 422; run-end reason; closed-vocabulary unit) |

The browser test (`test/browser/rx-missing-patient.browser.test.js`) passes on HEAD: the 422 species-missing card and the 404 patient-not-found card.

## Edge cases probed

### #231

- **Call sites.** `grep -rnE '\.(acquire|release|success|failure)\(' lib server.js scripts` finds four breaker calls, all in `run()` (`lib/agents/providerPool.js:238,252,257,258,259`), and every one passes the token. The other matches are leases, locks and PostgreSQL clients, not breakers. `lib/agents/failoverSession.js` never touches a breaker.
- **Randomised probe** (scratch script; not committed). There were 2,000 breakers × 200 random steps: acquire, advance the fake clock by 0 to 40 s, or settle a random outstanding token with success, failure or release, with 10% of tokens used twice. The probe checked three things: no non-trial token ever changes the generation of a half-open breaker or closes a circuit; a second use of a token never changes state; there's never more than one pending trial. Result: 400,000 steps, 5,080 trials, 2,785 recoveries, **0 violations**.
- **Covered by the story's tests and confirmed by the mutations above:** many overlapping attempts (20) in any order during a trial; release during a trial (stale release ignored, the trial's own release frees it); a trial that times out (doubling to the 5 min cap); a token used twice; a missing token, `true`, a reason string or a foreign token (TypeError); a generation 2 trial with generation 1 completions; HA-09 one alert per episode under a stale success; HA-10, where an unevaluated alternate is never used in production during a pending trial.
- **D2 (closed-generation failures don't count after the circuit has opened):** the plan asked for this to be decided and tested, and it's documented and tested. I agree with the choice.
- `snapshot()` now includes `generation`. Its only consumer, `status()` (line 276), picks fields explicitly, so `/api/agents/status` is unchanged.

### #233

- Both race orders are asserted explicitly: approve at `ttl − 1` then the deadline passes; the deadline passes then approve. Each proposal has exactly one terminal event, the losing decision leaves `savedState` identical, the losing reviewer isn't on the expired terminal, and nothing is left pending.
- The repeated run under load and the preload runs are above.
- The harness mocks only `setTimeout`, so a store path that retried on `setTimeout` could hang. That didn't happen in 150 loaded trials or in three full PostgreSQL runs.

### #73

- **Deleted patient.** The app has no patient delete. A patient that disappears between the route's check and `consult` returns 404 with `PATIENT_NOT_FOUND`, which the integration test covers ("patient gone after the route's check").
- **Archived patient** (`isActive: false`, which sets `deathDate`). The route's #74 pre-check returns 409 before any turn audit, and direct callers get `patient_deceased` from `consult` before the species check. That holds even when the species is missing (unit "order is kept").
- **Empty or whitespace species.** The real store refuses an empty or whitespace species on load (`lib/storedRecords.js`), so the store can only hold an absent or `null` species. `""` and `"   "` reach `consult` only from other callers and return `species_missing`, tested through a store wrapper. A non-string species is `invalid_species`.
- **Route callers versus direct callers.** The route's own 404 for a missing patient happens before the run. `consult`'s `not_found` maps to 404 with its own message and code. The direct callers are `lib/agentSession.js` (a gate wrapper) and `lib/eval/rx.js`. The eval's species-refusal path still expects `invalid_species`, and no Rx golden has an empty or null species, so the scan found none and the Rx replay passes.
- **Closed audit vocabulary.** `workflow.run_end` uses `result.code` only when it's one of `species_missing`, `not_found` or `invalid_species`, and otherwise `agent_error`. All three are in `METADATA_REASONS`, and free-text neighbours are refused (unit). `rx_consultation_result` metadata carries only `source` and `status`, so no patient values appear.
- **Ask Rx card.** `public/rx.js` shows the server's text for `PATIENT_NOT_FOUND`, `SPECIES_MISSING` and `INVALID_SPECIES`. An ordinary unverifiable 422 keeps its generic text. Both cards are checked in Chrome.

## Findings

| ID | Severity | Story | Evidence | Proposed fix |
| --- | --- | --- | --- | --- |
| N1 | Nit | #73 | `docs/devops/multi-agent-rx.md:90` lists the Ask Rx statuses (403, 404, 400, 503, 422 unverifiable, 502) but not the new 422 for a patient with no species recorded, or the existing 422 for an unrecognised species. The 404 sentence also doesn't say that `consult` can return it after the route's check. | Add one sentence to that paragraph: "a patient with no species recorded returns 422 `SPECIES_MISSING`, an unrecognised species 422 `INVALID_SPECIES`, and a patient removed after the route's check 404 `PATIENT_NOT_FOUND`; none writes an A2A row or opens a session." |
| N2 | Nit (pre-existing test, host timing) | — (#185 test; #73 adds load) | The first `npm run test:browser` run failed `test/browser/rx-outage.browser.test.js:55`: headless Chrome's `--dump-dom` returned nothing within the 22 s `run(...)` timeout. It passed 3/3 alone on HEAD, 1/1 on `main` 0150ce7, and 6/6 in further full runs, so 1 failure in 7 full runs. The browser files launch Chrome in parallel, and #73's new file adds two more launches. | File a flake issue. Either raise the per-launch timeout (or lower `--virtual-time-budget`) in the Chrome-dump helpers, or run `test:browser` with `--test-concurrency` capped, so a cold Chrome start under contention doesn't fail the suite. |
| N3 | Nit | #233 | The preload's default (`VET_DELAY_COUNT=1`) delays only the first ≤10 ms timer in the process. Run over the whole old `test/agent-workflow-integration.test.js` without `--test-name-pattern`, it passes (6/6), because an earlier test uses up the delay. The developer's `red.log` uses the pattern, so the evidence is valid, but `delay-observation.mjs`'s usage comment and `converge.md` don't mention the pattern. | Add to the usage comment: "isolate the race test with `--test-name-pattern`, or set `VET_DELAY_COUNT=all`". Over the whole old file, `all` also reproduces the old failure: 5 pass, 1 fail, and the race test is the one that fails. |

## What remains

- The coordinator can route N1 to the #73 developer and N3 to the #233 developer, and file N2 as a flake issue. None blocks delivery.
- GitHub delivery: push, PR, CI, merge, and closing the issues with this evidence.
- The owner records a new live Rx report, because the Rx digest changed.
