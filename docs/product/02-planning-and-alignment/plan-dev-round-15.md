# VetScribe development plan for round 15

**Base:** `origin/main` at `0150ce78ebd46bbf359de9c9d191af9e9277029b` (round 14 merged)
**Scope:** three bug stories, in priority order
**Estimate:** 6 points

These are the next three open bugs by priority. The following are excluded:
- **Round 13's issues** (#188, #191, #211, #232, #234), because that round is still in progress in another session.
- **#68 and #39,** which need paid live model evaluation.
- **#236 and #237,** because they change round 13's metrics collector.
- **#239,** which waits on an owner decision about the weight range.
- **#241 and #242,** test flakes found in round 14 and filed after this order was set.

The batch runs in parallel:
- one Claude developer per bug, each in its own worktree;
- one Claude validator, which integrates the branches, runs every suite and reviews for bugs and edge cases;
- the coordinator, which handles GitHub delivery.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#231](https://github.com/jbaker7989/VetManagementService/issues/231) Older model requests can settle another request's half-open circuit trial | P2 | 3 | Provider pool circuit breaker |
| 2 | [#233](https://github.com/jbaker7989/VetManagementService/issues/233) Agent-workflow approvals can expire before the test observes them | P2 | 1 | Test harness only |
| 3 | [#73](https://github.com/jbaker7989/VetManagementService/issues/73) Ask Rx for a missing or species-less patient | P2 | 2 | Rx agent result codes and the Ask Rx route |

#231 and #233 had no estimate on GitHub; this plan sizes #231 at 3 points and #233 at 1.

## Workflow and handoff

This is the same process as round 14 (see `plan-dev-round-14.md`, "Workflow and handoff"):

1. **Set up.** Each developer works in an isolated worktree based on the `r15/plan` branch. Read `AGENTS.md`, the constitution, the live issue and this plan.
   - Use synthetic fixtures and disposable databases only.
   - Make no paid model calls, and never read `.env` or `agent-home/memory/*.json`.
2. **Specify with Spec Kit.** Write `specs/<number>-<slug>/` with:
   - `spec.md`: the acceptance criteria verbatim, with IDs;
   - a clarification record;
   - `plan.md` and `tasks.md`;
   - `converge.md`.
3. **Test first.** Record a failing reproduction in `evidence/red.log` and the passing result in `evidence/green.log`. Each story needs at least one unit, one integration and one end-to-end test.
4. **Hand back.**
   - Each developer commits on its own branch, `r15/<number>-<slug>`.
   - It reports the commit, the AC-to-test matrix, the commands and counts, its decisions, and findings outside its scope.
   - Developers don't push or change GitHub.
5. **Integrate and validate.** The validator merges #231, #233 and #73 into `r15/integration`, in that order, and runs the checks below.
   - Findings go back to the owning developer through the coordinator.
   - The coordinator pushes, opens the PR, waits for CI, merges with a merge commit, and closes the issues with their AC evidence.

**Lessons from round 14:**
- **PostgreSQL fixtures:** a fixture that drops a database must wait for its backends to exit and attach error listeners to ending pools, as in `test/helpers/exportFixtures.js` (fb71ed1).
- **CI conditions:** CI runs the full suite at default concurrency against one shared PostgreSQL, so validate under load as well as alone.

**File ownership:**
- #231 owns `lib/agents/providerPool.js` (the breaker and its attempt integration) and `lib/agents/failoverSession.js` if needed.
- #233 owns `test/agent-workflow-integration.test.js` and any helper it adds. It changes no production code unless it finds a real defect, which goes to the coordinator first.
- #73 owns `lib/rxAgent.js` (the `consult` early returns and message constants), the Ask Rx route's status mapping in `server.js` (about lines 940–975), and the `public/rx.js` message display if needed.

## #231 Breaker trials belong to their own attempt

**Cause:** in `createBreaker` (`lib/agents/providerPool.js`, about lines 68–112), `success()`, `failure()` and `release()` act on the breaker's current state with no attempt identity. A request admitted while the circuit was closed can finish after the circuit has opened and a half-open trial has started. Its late success then closes the circuit, and its failure or release then changes the backoff, all before the real trial resolves.

- **AC1.** Only the attempt admitted as the current half-open trial may close, reopen or release that trial.
  - `acquire()` returns a token (an attempt or generation identity).
  - `success`, `failure` and `release` take that token.
  - Design the token so that existing callers can't forget it silently. Document the choice in `plan.md`.
- **AC2.** Completions from an older breaker generation can't alter a newer trial or reset its backoff. The original caller still gets its own result or error.
  - An older-generation failure while closed may still count toward the failure window. Decide this and test it.
  - A stale completion must never close an open or half-open circuit.
- **AC3.** While the actual trial is pending, other requests behave normally: they go to the alternate provider, or get "unavailable" if there's none.
  - The trial's own success resumes service.
  - The trial's own failure keeps the published backoff rules (doubling, up to the maximum).
  - The existing HA-09 and HA-10 behaviour is unchanged, including outage alerts once per episode and eval-gated eligibility.

| Test level | Assertions |
| --- | --- |
| Unit | With a fake clock: stale success, stale failure and stale release while the active half-open trial is pending leave it half-open with its backoff unchanged; the trial's own outcome settles it (AC1, AC2). |
| Integration | Two overlapping pool calls and a trial, coordinated with explicit promise barriers: exactly one trial, breaker state unchanged by the old completion, normal fallback to the alternate provider (AC1–AC3). |
| End-to-end | Overlapping HTTP clinic requests against local fake providers: a late response can't let another trial in early, and staff get the normal fallback or unavailable behaviour (AC3). |

The pool feeds the clinical behaviour digest only if it is hashed. Compute the clinical and Rx digests before and after, and report them.

## #233 Deterministic agent-workflow approval test

**Cause:** in `test/agent-workflow-integration.test.js` (about lines 107–143), three proposals share a 150 ms timeout. A 5 ms poll has to see all three before they expire, and a 148 ms real sleep stages the approve-versus-expiry race. A slow runner misses the window.

- **AC1.** Replace the short observation window and the 148 ms sleep with explicit barriers (proposal recorded, decision made) and a controlled expiry clock. Use the gate's injected `now` where it is supported, as #217 did for the durable-state tests.
- **AC2.** Verify both orders of the race explicitly: approve before expiry, and expiry before approve.
  - Each proposal gets exactly one terminal audit event.
  - The losing decision changes no record.
- **AC3.** The test passes with deliberately delayed observation, for example a preload that delays timers by 400 ms as in the issue, and in a repeated run under load.
  - Record the command, the run count (at least 100) and the load.
  - Keep the first failure if there is one.

| Test level | Assertions |
| --- | --- |
| Unit | The harness's controlled clock and its deadline boundary (just before, at, and after expiry) (AC1). |
| Integration | Both orders against the real SQLite authority, inspecting the durable terminal events and the saved records (AC2). |
| End-to-end | A normal chat or approval endpoint driven through both orders with a scripted model, checking the final record and audit state (AC2, AC3). |

## #73 Ask Rx stops early with specific codes

**Current state on `0150ce7`:** `consult` (`lib/rxAgent.js`, about lines 144–160) already stops before logging a request or opening a session when the patient is missing or has no species. Both cases return `code: "invalid_species"`, and the route maps that to 422. The model-call cost described in the issue is already gone; what remains is the specific codes and statuses.

- **AC1.** `consult` returns:
  - `{ ok: false, code: "not_found" }` before logging a request or opening a session when the patient is missing;
  - `{ ok: false, code: "species_missing" }` when the patient has no species;
  - the existing `invalid_species` for a species that is present but unrecognised.

  Keep the order: the deceased check (#74) and the catalog check stay where they are. A lookup failure stays `agent_failed`.
- **AC2.** The route maps `not_found` to 404 and `species_missing` to 422, each with a clear message, and Ask Rx in the browser shows it.
  - Update the route's documented rejections in `lib/httpAudit.js` if the audit contract lists them.
  - The route already checks that the visit and patient exist first, so `not_found` from `consult` mostly protects other callers. Test both paths.
- **AC3.** Tests show that, in both cases, no session is created and no agent-to-agent message row is written.

| Test level | Assertions |
| --- | --- |
| Unit | `consult` codes for a missing patient, no species, an unrecognised species and a deceased patient, with a session factory that fails the test if it is called (AC1, AC3). |
| Integration | A real store: no `agent_messages` rows and no session for either case; the route's status and message mapping (AC1–AC3). |
| End-to-end | HTTP Ask Rx for a visit whose patient has no species returns 422 with the message, and the browser card shows it (AC2). |

**Rx change:** this changes `lib/rxAgent.js`, so run the Rx and clinical replays and report the Rx behaviour digest before and after. The owner already has to record a new live Rx report after round 14, and one report after round 15 covers both rounds.

## Independent validation

The validator is a Claude worker on `r15/integration`.

**Review:**
- Review each diff and spec against its issue.
- Mutation-check each story: revert the production change and confirm its tests go red. For #233, reintroduce the timing window and confirm the delayed-observation run fails.
- Probe these edge cases:
  - **#231:** many overlapping attempts; release during the trial; a trial that times out; the token used twice; a breaker that reopens and admits a second trial (generation 2) while a generation-1 completion arrives.
  - **#233:** both race orders, repeated 100 or more times under load.
  - **#73:** a deleted or archived patient; species as an empty string or whitespace; the route compared with direct callers.

**Commands:**
- `npm ci`
- `npm test`, without PostgreSQL and with a disposable PostgreSQL 16 (password from `openssl rand -hex 16`); run it at least twice with PostgreSQL, under load
- both eval replays (`VET_EVAL_API_KEY=''`)
- `npm run test:browser` with `QA_CHROME`
- `npm run test:docker` and `npm run test:archive`
- `node scripts/audit-gate.js`
- `git diff --check`
- `actionlint`

Record the commands, the exact commit, counts and digests in `specs/round-15-validation/converge.md`.

**Severity:**
- **Blocker:** wrong clinical data, data loss or a security hole.
- **Important:** a reachable defect through the app's interfaces or repository files.
- **Nit:** anything else.

**Completion gate:** issues close only after the checks pass on the integrated head, CI passes on the PR, and the PR is merged.

## Results

All three bugs were fixed test-first by parallel Claude developers. A Claude validator integrated and accepted them, with no merge conflicts and no blocker or important findings. Evidence is in [`specs/round-15-validation/converge.md`](../../../specs/round-15-validation/converge.md) and each story's `specs/<n>-*/converge.md`.

| Issue | Outcome | Main change |
| --- | --- | --- |
| #231 | Accepted | `acquire()` returns a single-use attempt token. `success`, `failure` and `release` require it, and the breaker generation advances on every state change, so a stale completion can't close, reopen, release or re-time a pending half-open trial. Callers still get their own results. Also fixed: a stale success no longer resets the pool's down flag, which had caused a second HA-09 outage alert in one episode. |
| #233 | Accepted (test only) | Recorded and settled barriers plus a controlled clock replace the 150 ms window and the 148 ms sleep. Both race orders are verified explicitly. It passes with every short timer delayed, and 150 of 150 runs passed under load. |
| #73 | Accepted | `consult` returns `not_found` (route 404) and `species_missing` (route 422) before any agent-to-agent row or session is created, and `invalid_species` stays for unrecognised species. The audit run end records `not_found`, `species_missing` or `invalid_species` instead of `agent_error`. |

**Verification on the integrated head (1938a18 plus validation and doc commits):**

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 1,585 pass, 0 fail, 38 PostgreSQL-only skips |
| `npm test` with PostgreSQL 16 | 1,710 of 1,710 in each of three runs, two of them under 8 busy loops |
| Clinical replay | 36 cases; capture 100%, safety 100% |
| Rx replay | 24 of 24 |
| Browser | 62 of 62 on six reruns; one Chrome launch timeout on the first run (filed as #243) |
| Docker | 29 of 29 |
| Archive | 17 of 17 |
| Audit gate, `git diff --check`, actionlint | Clean |

**Mutation and probe checks:**
- Every mutation turned the new tests red:
  - #231: file revert 16 of 16; token-ignore 12 of 16; HA-09 down flag 1.
  - #233: the old test fails under the delay preload.
  - #73: 7 semantic mutations.
- A randomised breaker probe of 400,000 steps found no invariant violations, and every breaker call site passes its token.

**Findings:**

| ID | Severity | Story | Resolution |
| --- | --- | --- | --- |
| Audit reason | Important | #73 | Ask Rx refusals ended the workflow run as `agent_error`. Fixed test-first (4d85c59, dfb4eb2): the run now records `not_found`, `species_missing` or `invalid_species` from the closed vocabulary. |
| HA-09 down flag | Important | #231 | A stale success reset the pool's down flag and caused a second outage alert per episode. Fixed in d73d93d. |
| N1 | Nit | #73 | `docs/devops/multi-agent-rx.md` didn't list the new codes or statuses. Fixed. |
| N2 | Nit, pre-existing | Browser suite | Headless Chrome launch timeout under parallel launches, about 1 run in 7. Filed as [#243](https://github.com/jbaker7989/VetManagementService/issues/243). |
| N3 | Nit | #233 | The delay preload's usage note didn't say how to reproduce the old failure. Documented. |
| Notes | Nit | #73 | A stored whitespace-only species is refused on load (`agent_failed`). `rx_consultation_result` carries only a status. Neither changed this round. |

**Owner action:**
- The Rx behaviour digest moved from `d5f7e00e…` (after round 14) to `fd93002f…`. The clinical digest is unchanged at `a721937e…`.
- One new live Rx report and one new live clinical report at these digests cover rounds 14 and 15. Record them before re-enabling Ask Rx or backup-model eligibility. They are paid model calls.

**Round 13:** it was still in progress in another session at delivery, and `main` was at `0150ce7`.
