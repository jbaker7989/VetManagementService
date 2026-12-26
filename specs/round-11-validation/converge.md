# Round 11 validation — first integration

**ROUND 11 HAS NOT CONVERGED.** Two important findings remain, both root suites fail on integration-test incompatibilities, and cumulative whitespace fails on imported story evidence. No blocker was found. The validator made only the authorized merge resolutions; no feature fixes, push, PR or GitHub changes were made.

Feature head tested: **`b916fe3`** on `r11/integration`, based on `r11/plan` `90b8477` and `origin/main` `16d0db9`. The evidence commit immediately above that feature head is the integration head returned in worker_done. Full hashes: [heads](heads.log); merge parents and messages: [integration-merges](integration-merges.log).

## Integration and every resolution

All five merges used `--no-ff`, in the requested order and at the requested heads.

| Issue / source | Merge | Resolution |
| --- | --- | --- |
| #214 `20af5c7` | `da2ee4d` | Clean merge; no manual resolution. |
| #185 `ed60490` | `f0cc43f` | `lib/auditEvents.js` conflicted: retained one `provider_unavailable` plus `not_evaluated`. Added the real `providerPool` argument to `createAgentJobs` in `lib/agentSession.js:91`. Imported that same process pool as `defaultProviderPool` in `server.js` and made it the `createApp` default at line 84, so the actual server's status route uses it. Both `candidates()` and `status()` remain awaited by their consumers. `lib/rxAgent.js` and `server.js` otherwise auto-merged, retaining model selection, error handling and served-model metadata. |
| #208 `7082024` | `d9061bd` | Clean merge; `.env.example` and the runbook auto-merged, retaining the new provider configuration and removing the direct-write setting. |
| #88 `43ae120` | `fe9eea5` | Clean merge; `public/app.js`, `public/index.html` and `server.js` auto-merged, retaining outage UI/handling and bulk preview/confirm changes. |
| #74 `cf396e5` | `b916fe3` | Three manual conflicts: `lib/auditEvents.js` now has exactly one each of `provider_unavailable`, `not_evaluated`, `patient_deceased`; `lib/httpAudit.js` keeps all three once in its reason allowlist; `server.js:904` combines the deceased denial outcome/reason with provider-unavailable failure mapping. Auto-merges in `lib/rxAgent.js`, `lib/store.js` and `public/app.js` retain both sides: pool/outage plus deceased consultation checks, create-match CAS plus deceased prescription enforcement, and upload/banner plus deceased-button behavior. |

`ROUTE_INVENTORY` retains every existing route and the new `/api/agents/status` entry. No stub was deleted: the #185 pool double remains useful for its isolated outage tests. The actual runtime uses #214's pool. The newly activated AC3 real-pool test was executed, not skipped; its fault injection mismatch is N4 below.

## Command table

Logs are from the merged feature head above. All required commands executed; none was omitted. Both full root suites use **`--test-concurrency=2`**, passed through `npm test`; the browser suite also uses 2 and Docker retains its script's concurrency 1. Exit codes and durations: [commands.json](commands.json); reproducible runner: [run-validation.py](run-validation.py).

| Command | Result | Pass | Fail | Skip | Evidence |
| --- | --- | ---: | ---: | ---: | --- |
| `npm ci` | PASS, exit 0 | — | — | — | [log](npm-ci.log) |
| `VET_PG_TEST_URL=<ephemeral> npm test -- --test-concurrency=2` | FAIL | 1549 | 7 | 0 | [log](npm-test-postgres.log) |
| `node --test test/durable-state-integration.test.js`, isolated with PG | PASS | 6 | 0 | 0 | [log](durable-state-alone.log) |
| `npm test -- --test-concurrency=2`, without PostgreSQL | FAIL | 1449 | 5 | 29 | [log](npm-test-no-postgres.log) |
| `QA_CHROME=<local Chrome> npm run test:browser -- --test-concurrency=2` | PASS | 59 | 0 | 0 | [log](browser.log) |
| `npm run test:docker` | PASS | 29 | 0 | 0 | [log](docker.log) |
| `npm run test:archive` | PASS | 16 | 0 | 1 | [log](archive.log) |
| `npm run test:eval -- --replay` | PASS, capture/safety 100% | 36 cases | 0 | 0 | [log](eval.log) |
| `npm run test:eval -- --suite rx --replay` | PASS, all thresholds 100% | 24 cases | 0 | 0 | [log](eval-rx.log) |
| `actionlint` | PASS, exit 0 | — | — | — | [log](actionlint.log) |
| `node scripts/audit-gate.js` | PASS, exit 0 | — | — | — | [log](audit-gate.log) |
| `git diff --check` | PASS, exit 0 | — | — | — | [log](diff-check.log) |
| `git diff --check origin/main...HEAD` | FAIL, exit 2: 132 imported whitespace errors | — | — | — | [log](cumulative-diff-check.log), [counts](whitespace-summary.json) |
| Real-server, two-provider outage scenario | PASS | 1 | 0 | 0 | [program](outage-scenario.test.js), [log](outage-scenario.log) |
| Focused review probes | Expected findings reproduced | 5 | 2 | 0 | [program](review-probes.test.js), [log](review-probes.log) |
| Five story mutation selections, removed hunk | Expected RED | 0 | 10 | 0 | [selections/exits](mutations.json) |
| Same selections after restoration | PASS | 10 | 0 | 0 | [selections/exits](mutations.json) |

The seven PostgreSQL failures are N4 (one), N5 (one) and N6 (five). Without PostgreSQL the same failures recur, with two PostgreSQL N6 cases absent. These are not timing failures. The 29 root skips and one archive skip are optional PostgreSQL cases when that URL is absent; the PG root suite has zero skips. The known pre-existing 50 ms durable-state flake did **not** reproduce in either full run or the isolated 6/6 run and is not a blocker.

PostgreSQL was `postgres:16`, container **`vet-pg-r11-validate`**, a random port bound only to `127.0.0.1`, database `vet_test`. Its password came from `openssl rand -hex 16` and was held only in process environment/memory, never evidence or command arguments. The runner removes the container and anonymous volumes in `finally`: [cleanup](postgres-cleanup.log). The final container inventory was empty for that name. No real provider keys were read or set, and no paid/live model evaluations were run. Local stub model definitions use the existing fixed noncredential placeholder. Evidence uses synthetic records only. No `agent-home/memory/*.json` changes were made. Validator logs have trailing line whitespace normalized for storage; imported story evidence remains unchanged.

## Real-server outage results

[outage-scenario.test.js](outage-scenario.test.js) starts the actual `server.js` child, its real sessions, provider pool, SQLite approval gate and background job worker, with two OpenAI-compatible local HTTP stubs. Its temporary model definitions and data directory are deleted afterwards. Synthetic clinical/Rx report fixtures are explicitly test-only gate fixtures, not model-quality evidence. Rx is enabled against those fixtures before the child starts. The local development actor exercises the normal HTTP APIs; no authentication bypass was added to feature code.

| Stage | Observed result |
| --- | --- |
| Both stubs up | Chat answered `Primary answer.` and recorded the primary provider/model. |
| First stub killed | Chat answered `Failover answer.` on the evaluated secondary; one user turn remained in history and failover was logged. |
| Pending proposal, then second stub killed | Staff approval returned 200/approved and saved the synthetic patient. The interrupted proposing turn ended with an error and did not replay its write. |
| Both down, chat | NDJSON returned the prescribed unavailable message and `PROVIDER_UNAVAILABLE`. |
| Both down, Rx consultation | HTTP **503**, `PROVIDER_UNAVAILABLE`, and the prescribed unavailable text; no recommendation. The separate UI formatter probe exposes N2. |
| Both down, closing a seeded visit | Real worker moved `visit-summary` to **deferred, attempts 0**; disabled `bill-draft` remained skipped/agent_off. |
| Provider status | Initially still `available:true` while failure counts were below the breaker threshold; after bounded extra synthetic chat attempts, both breakers were open and `available:false`. This is the implemented threshold behavior, not an immediate health probe. |
| Deterministic service | The approval saved and `/health` stayed 200 throughout. An all-down critical alert was in the outbox. |

The final scenario passed 1/1. The first probe version reached the same Rx/deferred outcomes but failed an over-specific assertion requiring the *first* all-down diagnostic to name `clinic`; the added Rx call legitimately emitted it first. That harness assertion was broadened without feature changes: [initial](outage-scenario-initial.log). [Expanded intermediate run](outage-scenario-expanded.log) also passed before adding the final breaker-status check.

## Findings

Severity follows the requested boundary. Important findings below have ordinary repository/GitHub or application UI paths; N3 needs host/login configuration and is therefore a nit. Test-only incompatibilities and whitespace are nits, but their failed gates still prevent convergence.

### N1 — important — #214 — documented deployment never installs the model list

**Location:** `docs/devops/production-runbook.md:336`; missing wiring in `.github/workflows/deploy.yml:39` and the managed-key list at line 143.

**Concrete failure:** the owner follows “Add a provider”: records the secondary's evaluations, adds its credential on the VM, appends the secondary to `VET_AGENT_MODELS` in the GitHub environment and deploys. The workflow never references `vars.VET_AGENT_MODELS`, never transports it and never writes it. With no manually installed VM list, the application still sees only the legacy provider/model pair; killing that primary makes clinical work unavailable despite the documented secondary setup. This breaks the normal deployment path for HA-10 and requires no control of host binaries or login environment. Either the documentation must accurately direct the owner to an effective supported configuration or deployment must implement the documented variable. The focused assertion that the workflow consumes the documented variable fails in [review-probes.log](review-probes.log). No deployment or GitHub change was performed.

### N2 — important — #185 — Ask Rx replaces the outage message with a false log-outage message

**Location:** `public/rx.js:82`, with the 503 mapping at line 9; the correct backend response is `server.js:914`.

**Concrete failure:** a veterinarian clicks Ask Rx with both configured providers unavailable. The real HTTP scenario returns 503 with `code: PROVIDER_UNAVAILABLE` and the prescribed assistant-unavailable message. `jsonRequest` preserves that code, but `failureMessage` only preserves the deceased/catalog special cases and maps every other 503 to “The recommendation log is unavailable. Nothing can be returned or proposed.” The ordinary Rx UI therefore hides the required provider-outage response and reports failure of a working deterministic log. This violates K3's user-facing availability contract for normal Ask Rx operation. The exact exported UI formatter reproduces the wrong text in [review-probes.log](review-probes.log); the existing browser suite covers the banner but not this Rx outage case.

### N3 — nit — #214 — empty production configuration skips the eligibility wrapper

**Location:** `lib/agents/failoverSession.js:33`, reached from `lib/agentSession.js:163`.

**Concrete scenario:** an operator removes all explicit model settings while the runtime has its own stored/default model and usable login. `installFailover` returns the original session instead of enforcing production eligibility, even though the empty pool's status says unavailable. A scripted-session proof invokes the original prompt with eligibility false. No real model or login was accessed. This is an exception to the absolute K2 claim, but realizing it requires host/configuration or stored-login control; the normal GitHub deployment requires the legacy pair, so it is a **nit under the stated boundary**. No unevaluated failover was found with a nonempty production model list.

### N4 — nit — #185 — newly activated real-pool AC3 test injects the stub's error shape

**Location:** `test/ha09-provider-outage-integration.test.js:143`.

**Concrete failure:** after integration the test runs against #214, but injects a plain `Error` with `status/failover` properties. The real pool only classifies the adapter's `ProviderAttemptError`; these errors never open its breaker, so line 144 fails in both full suites. A focused real-pool probe using `ProviderAttemptError('server_error')` opens the primary after five failures and proves the secondary is never used. The real-server scenario additionally proves a genuine connection outage defers the actual job. Fix the fixture contract; this failure is not evidence that production draft jobs fail over.

### N5 — nit — #185 — no-pool status fixture still assumes pre-integration wiring

**Location:** `test/ha09-provider-outage-integration.test.js:230`, assertion at line 235; integration default at `server.js:84`.

**Concrete failure:** `createApp` now defaults to the authorized real process pool. The test's final app omits the argument but expects the old null-pool result (`available:true`). With no configured test models, the actual pool correctly reports `available:false`. Its explicitly injected pool/staff/admin assertions pass before that assertion. A true “without a pool” test must pass `providerPool:null` explicitly. Both full suites fail this obsolete expectation.

### N6 — nit — #208 (with #88 contract) — sensitive-update fixtures now trip duplicate-row rejection first

**Location:** `test/mcp-bulk-sensitive-updates.test.js:69`, line 95 and the e2e CSV at line 126; duplicate detection in `lib/intake.js:154`.

**Concrete failure:** these fixtures send several rows for the same existing patient in one file and expect some rows held and another saved. #88 now intentionally rejects **all** rows for that patient before #208's sensitive-update holder, so the expected held-row list and e2e error text differ. Five PG-enabled / three no-PG cases fail. No sensitive write leaked: the file is rejected for duplicates. Test these normalization/sensitive-field cases with independent patients or separate uploads, retaining a separate duplicate-file assertion. Independent stale-weight and create-race probes pass against the merged pipeline.

### N7–N10 — nits — imported evidence whitespace

The cumulative diff has 132 whitespace errors across seven imported files; the validator did not rewrite developer evidence. Full locations are in [cumulative-diff-check.log](cumulative-diff-check.log).

| ID | Owner | First location | Concrete effect |
| --- | --- | --- | --- |
| N7 | #74 | `specs/074-rx-deceased/evidence/red.log:60` | 24 trailing-whitespace errors fail the cumulative gate. |
| N8 | #88 | `specs/088-bulk-upload-diff/evidence/red.log:59` | 36 trailing-whitespace errors fail the cumulative gate. |
| N9 | #185 | `specs/185-ha09-provider-outage/evidence/red.log:135` | 34 trailing-whitespace errors fail the cumulative gate. |
| N10 | #208 | `specs/208-dep03-remove-direct-writes/evidence/mutation-bulk-sensitive.log:46` | 38 errors across four evidence logs fail the cumulative gate. |

## Checklist review and mutation evidence

| Checklist | Result and evidence |
| --- | --- |
| Unevaluated Rx/clinical model, including failover, half-open, restart, typo and async cache | For a nonempty production list, eligibility is awaited and requires an exact provider/model's current suite/behavior evidence before any breaker acquire. Restart loses the cache and reloads evidence. The cache stores only resolved booleans and exceptions deny eligibility; no promise truthiness bypass found. Half-open is downstream of the same evaluated list. Malformed list entries stop startup; an unknown runtime ID can fail selection but does not send to an unevaluated model. Development first-model allowance is explicit. Empty-config exception is N3. |
| Mid-turn failover repeats a write / two proposals | No demonstrated duplicate. Read work can repeat as part of an intentional restart; every write/unknown-tool start sets `writeRan`, making any failure final. Message history is reset before retry. New final-error pool test and real-server approve-after-kill scenario pass. |
| Deferred job stale, switched off, loop | Existing SQLite/PG tests pass for source-change and 25-hour expiry. Claims use stored transaction time and deferred attempts are returned. An unavailable pool leaves deferred work unclaimed; a mid-run outage imposes 15 s retry delay. A focused real-pool test switches a deferred agent off, advances breaker time, then confirms skipped/agent_off and zero model calls. No late-model or tight-loop path found. |
| #208 any unscoped MCP write | All three write tools call `requireClinic`; removed direct-write functions/branches are gone. The six mode/old-variable matrix tests pass. Clinic-scoped upserts retain HTTP staff approval. The established restricted clinic-scoped bulk path remains identity-bound. No unscoped write path found. |
| #208 sensitive-field race after merge | **Covered, no remaining finding.** The MCP path calls the same `commitIntake`; `lib/intake.js:223` rejects changed diffs and line 225 requires checked rows for current high-risk updates. MCP supplies no checked rows. Store CAS at `lib/store.js:536` and transactional create-match at line 542 detect a concurrent change and force the re-plan/reject. Focused old-weight and create-to-update probes preserve the intervening staff value and create no duplicate. |
| #88 unseen changes / PG duplicate race | Preview uses `buildDiff`; confirmation checks every current before/after tuple against the saved preview. A conflict retries at most three times. New create match and version checks run in the write transaction. PostgreSQL serializable transactions also take the writer lock before their first snapshot. All new SQLite/PG create-race and concurrent-confirm tests pass. Matching remains by explicit id or pet+owner name; ownerless creates have no identity match, as documented. |
| #74 deceased model/save paths | HTTP route and real Rx agent both check before consultation work; existing route-to-agent death race test passes. Every new medication passes the deceased check inside the store write transaction, including approval/MCP/chat, so an approval queued while alive cannot save after death. Browser hides Ask Rx and preserves a stale page's 409 message. Existing history/revert behavior is retained. No new-prescription bypass found. |

Mutation checks used a disposable tracked-source copy excluding `agent-home/memory/`, `.env` and validator evidence, with only a node_modules symlink. The integration feature tree was never mutated. [mutations.py](mutations.py) and [mutations.json](mutations.json) specify each exact hunk/selection:

| Owner | Removed behavior | Expected red / restored result |
| --- | --- | --- |
| #214 | Production evaluated-candidate filter | 1 fails / 1 passes: [red](mutation-214-red.log), [restored](mutation-214-restored.log) |
| #185 | Deferred state and returned attempt | 1 fails / 1 passes: [red](mutation-185-red.log), [restored](mutation-185-restored.log) |
| #208 | Clinic-identity refusal in MCP write gate | 6 fail / 6 pass, all modes and old-variable variants: [red](mutation-208-red.log), [restored](mutation-208-restored.log) |
| #88 | Reject unseen confirm-time changes | 1 fails / 1 passes: [red](mutation-88-red.log), [restored](mutation-88-restored.log) |
| #74 | Rx agent's deceased-patient preflight | 1 fails / 1 passes: [red](mutation-74-red.log), [restored](mutation-74-restored.log) |

Next: route N1 to #214 and N2 to #185, reconcile N4–N6's test contracts, clean imported evidence whitespace and revalidate. **Round 11 has not converged.**
