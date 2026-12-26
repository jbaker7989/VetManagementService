**Latest result: ROUND 11 HAS CONVERGED — see the second-pass section below.**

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

## Second pass — all findings closed and convergence

**ROUND 11 HAS CONVERGED.** No blocker, important finding or outstanding first-pass nit remains. Every required command passed, the real-server outage and UI formatter checks passed, and the new fix tests fail when their fixes are removed. The first-pass evidence and its failed results above remain intact as historical evidence.

Exact merged feature head tested: **`18447477dc06362d15d38cf015081646a27d196b`**. The evidence commit immediately above this head is the final `r11/integration` head returned in worker_done. The first-pass validation commit `b6667e9` remains an ancestor. [Full heads](pass-2/heads.log), [merge parents](pass-2/integration-merges.log).

### Integration

All five follow-up merges used `--no-ff`, in the requested order, with **no textual conflicts and no validator feature edits**.

| Source | Merge | Result |
| --- | --- | --- |
| `r11/fix-214` `44657ce` (includes test-first `f83ba97`) | `a3f512f` | N1 deployment model-list transport/validation/install; N3 empty-production-config refusal. |
| `r11/fix-185` `9a05a4e` | `d9a4b36` | N2 UI text; N4 real-pool error shape; N5 explicit no-pool fixtures; N9 whitespace. |
| `r11/fix-208` `0087019` | `eb47db2` | N6 independent-patient fixtures and explicit duplicate-file case; N10 whitespace. |
| `r11/88-bulk-upload-diff` `547e068` | `69f13c3` | N8 whitespace only. |
| `r11/74-rx-deceased` `b7ab2d4` | `1844747` | N7 whitespace only. |

### Full command table

The full root suites again used **`--test-concurrency=2`**, as did the browser suite; Docker retains concurrency 1 in its package script. No full-suite rerun was needed. [Exact commands, exit codes and durations](pass-2/commands.json), [runner](pass-2/run-validation.py).

| Command | Result | Pass | Fail | Skip | Evidence |
| --- | --- | ---: | ---: | ---: | --- |
| `npm ci` | PASS | — | — | — | [log](pass-2/npm-ci.log) |
| `VET_PG_TEST_URL=<ephemeral> npm test -- --test-concurrency=2` | PASS | 1561 | 0 | 0 | [log](pass-2/npm-test-postgres.log) |
| `node --test test/durable-state-integration.test.js`, isolated with PG | PASS | 6 | 0 | 0 | [log](pass-2/durable-state-alone.log) |
| `npm test -- --test-concurrency=2`, without PostgreSQL | PASS | 1458 | 0 | 29 | [log](pass-2/npm-test-no-postgres.log) |
| `QA_CHROME=<local Chrome> npm run test:browser -- --test-concurrency=2` | PASS | 60 | 0 | 0 | [log](pass-2/browser.log) |
| `npm run test:docker` | PASS | 29 | 0 | 0 | [log](pass-2/docker.log) |
| `npm run test:archive` | PASS | 16 | 0 | 1 | [log](pass-2/archive.log) |
| `npm run test:eval -- --replay` | PASS, capture/safety 100% | 36 cases | 0 | 0 | [log](pass-2/eval.log) |
| `npm run test:eval -- --suite rx --replay` | PASS, all thresholds 100% | 24 cases | 0 | 0 | [log](pass-2/eval-rx.log) |
| `actionlint` | PASS, exit 0 | — | — | — | [log](pass-2/actionlint.log) |
| `node scripts/audit-gate.js` | PASS, exit 0 | — | — | — | [log](pass-2/audit-gate.log) |
| `git diff --check` | PASS, exit 0 | — | — | — | [log](pass-2/diff-check.log) |
| `git diff --check origin/main...HEAD` | PASS, exit 0 | — | — | — | [log](pass-2/cumulative-diff-check.log) |
| Real-server outage plus Rx UI formatter | PASS | 1 | 0 | 0 | [program](pass-2/outage-scenario.test.js), [log](pass-2/outage-scenario.log) |
| Updated review probes | PASS | 7 | 0 | 0 | [program](pass-2/review-probes.test.js), [log](pass-2/review-probes.log) |

The 29 no-PG root skips and single archive skip are optional PostgreSQL cases; the PG root suite has no skips. The known pre-existing durable-state timing flake did not reproduce in either full suite or the isolated 6/6 run. PostgreSQL again used `postgres:16`, container `vet-pg-r11-validate`, a random loopback-only port and a fresh `openssl rand -hex 16` password held only in process environment/memory. Container and anonymous volumes were removed in `finally`: [cleanup](pass-2/postgres-cleanup.log). No password was committed. No paid model calls, real provider keys, push, PR, deployment or GitHub changes were used; no `agent-home/memory/*.json` files were edited.

### Outage and finding closures

The real `server.js` scenario again ran two local stub provider servers with synthetic records and explicitly test-only clinical/Rx evaluation fixtures. Chat answered on the primary, then the evaluated secondary after the first server was killed. A pending approval saved with both providers down; its interrupted write turn was not retried. Subsequent chat returned `PROVIDER_UNAVAILABLE`, an Rx consultation returned 503 with that code, the real draft worker deferred `visit-summary` at attempts 0, and a disabled bill agent stayed skipped. Both breakers opened after their configured failure threshold, status became unavailable, and `/health` remained 200. The actual Rx response was passed through the exported UI formatter and retained the prescribed assistant-unavailable text. The separate new Chrome test also exercises the Ask Rx click/submit/error UI and passed in the full browser suite.

| Finding | Closure evidence |
| --- | --- |
| N1, important, #214 | Workflow reads `vars.VET_AGENT_MODELS`, validates its list grammar/length before SSH, transports it as argument 7 with the established v-prefixed base64 encoding, treats it as a managed key and writes one safe assignment or none when unset. The new workflow test, 18 normalization cases and four actual-switch Compose-source cases pass. |
| N2, important, #185 | `public/rx.js` preserves the server message when `error.code === PROVIDER_UNAVAILABLE`; unrelated 503 log errors retain their old message. New unit and browser tests plus the real-server response/formatter assertion pass. |
| N3, nit, #214 | Empty production pools now install the wrapper and reject every prompt with `PROVIDER_UNAVAILABLE`, reason `no_model`, without reaching the runtime default. New unit coverage includes clinic, Rx and draft agents. Reconstructed-pool and refresh probes also pass. |
| N4, nit, #185 | The real-pool AC3 test now injects `ProviderAttemptError`, asserts primary open/secondary closed, then confirms no secondary candidate or model call and a deferred job. It runs and passes with no skip in both full root suites. |
| N5, nit, #185 | No-pool fixtures explicitly supply `providerPool:null`; process-pool runtime wiring remains intact. The status route test passes in both full suites. |
| N6, nit, #208 with #88 | Each sensitivity/normalization case has its own patient, retaining every assertion on unchanged sensitive values, permitted updates and new patients. A separate duplicate-file test verifies both duplicate rows are rejected and neither field changes. SQLite, PostgreSQL and the real MCP e2e cases pass. |
| N7–N10, nits, #74/#88/#185/#208 | Cumulative whitespace now passes. All seven originally affected evidence files have identical content when trailing whitespace is ignored: [comparison](pass-2/whitespace-closures.json). |

### Review of deployment hardening and no-model behavior

The new model list extends the existing managed-key mechanism rather than creating another file-install path. Its permitted characters cannot insert a shell command, Compose interpolation, quote or new assignment. The optional list is appended as the seventh remote argument; existing mode/image positions stay unchanged. The managed-key expression still requires an assignment delimiter, so the legacy model key does not accidentally match the plural list or unrelated prefixes. Empty input removes older list assignments and leaves the legacy pair.

The round 10 guarantees remain: leading BOM and CRLF normalization precede managed-key filtering; export, indentation, spaces and colon assignment forms are removed; the source-processing pipeline checks both statuses; unmanaged key-name retention is checked before managed values are appended; the candidate is mode 600 beside the old file; real Compose verifies it before one atomic `mv`; traps remove only the candidate. All five remote Compose entrypoints still unset `COMPOSE_ENV_FILES`, `COMPOSE_DISABLE_ENV_FILE`, `COMPOSE_FILE` and `COMPOSE_PROJECT_NAME` and name both the Compose file and env file explicitly.

These are executable synthetic-fixture probes against the current workflow, not a real VM deployment or printed configuration. The exact final switch invocation uses real Compose configuration resolution in place of `up`, capturing only synthetic fixture data privately and reporting comparison results. [Probe runner](pass-2/run-deploy-probes.py), [exits/durations](pass-2/deploy-probes.json), [shared fixture](pass-2/deploy_probe_helpers.py).

| Probe | Result | Evidence |
| --- | --- | --- |
| Existing mode BOM/export/spaces/CRLF variants × three modes; conflicting login modes | 15 intended modes; 2 mismatches refused with old bytes unchanged | [program](pass-2/probe-deploy-readback.py), [log](pass-2/probe-deploy-readback.log) |
| New list BOM/export/spaces/colon/CRLF/BOM+CRLF × unset/single/multiple models | 18/18 exact lists, intended production mode, retained unrelated values, one-or-zero assignments, no candidate | [program](pass-2/probe-model-normalization.py), [log](pass-2/probe-model-normalization.log) |
| Final switch with default, alternate env, disabled default env, file/project redirection | 4/4 final modes and model lists match; all five entrypoints explicit | [program](pass-2/probe-model-compose-sources.py), [log](pass-2/probe-model-compose-sources.log) |
| Original final-switch mode-only matrix | 4/4 | [program](pass-2/probe-compose-interpolation.py), [log](pass-2/probe-compose-interpolation.log) |
| Empty unmanaged-key set, silent dropped keys, grep exit 2 | Legitimate empty set succeeds; both faulty filters refuse with old bytes unchanged | [program](pass-2/probe-deploy-key-retention.py), [log](pass-2/probe-deploy-key-retention.log) |
| Source normalization exits 74 | Refused; old file/marker preserved; candidate removed | [program](pass-2/probe-deploy-read-error.py), [log](pass-2/probe-deploy-read-error.log) |
| Verify mismatch, HUP, TERM before install | Exits 1/129/143; old bytes unchanged; no candidate; same filesystem | [program](pass-2/probe-deploy-interruption.py), [log](pass-2/probe-deploy-interruption.log) |
| Final rename exits 66 | Old bytes unchanged; no candidate; same filesystem | [program](pass-2/probe-deploy-install-failure.py), [log](pass-2/probe-deploy-install-failure.log) |

Production no-model refusal is upstream of attempts and breaker acquisition. It does not depend on cached eligibility or a previous breaker state; newly constructed pools after restarts re-read configuration and reject an empty list. Model configuration is an immutable process/pool snapshot: `refresh()` reloads eligibility, not configuration. Changing the source env object and refreshing an initially empty pool still refuses; deployment recreates the process/pool for configuration changes. The probe reinstalls wrappers over the same scripted session across three reconstructed pools and observes zero runtime-default prompts. The development-only default-model allowance and single warning remain explicit and tested. No unevaluated-model bypass or new restart/reload issue was found.

### New-test mutation checks

All seven selected fix checks fail without their fix and pass after restoration, without skips. Mutations run only in a disposable tracked-source copy excluding `agent-home/memory/`, `.env` and validation evidence; feature files in the integration tree were never mutated. [Program](pass-2/mutations.py), [exact commands/exits](pass-2/mutations.json).

| Selection | Removed fix | Result |
| --- | --- | --- |
| #214 N1 workflow test | Restore pre-fix deployment workflow | RED 1 / restored PASS 1: [red](pass-2/mutation-214-N1-red.log), [restored](pass-2/mutation-214-N1-restored.log) |
| #214 N3 production-empty test | Restore empty-list early return | RED 1 / restored PASS 1: [red](pass-2/mutation-214-N3-red.log), [restored](pass-2/mutation-214-N3-restored.log) |
| #185 N2 UI unit test | Restore pre-fix formatter | RED 1 / restored PASS 1: [red](pass-2/mutation-185-N2-unit-red.log), [restored](pass-2/mutation-185-N2-unit-restored.log) |
| #185 N2 Chrome test | Restore pre-fix formatter | RED 1 / restored PASS 1: [red](pass-2/mutation-185-N2-browser-red.log), [restored](pass-2/mutation-185-N2-browser-restored.log) |
| #185 N4 real-pool AC3 | Restore pre-fix fault fixture | RED 1 / restored PASS 1: [red](pass-2/mutation-185-N4-red.log), [restored](pass-2/mutation-185-N4-restored.log) |
| #185 N5 status route test | Restore pre-fix no-pool fixture | RED 1 / restored PASS 1: [red](pass-2/mutation-185-N5-red.log), [restored](pass-2/mutation-185-N5-restored.log) |
| #208 N6 fixture suite | Restore pre-fix multi-row/same-patient fixtures | RED 3 (1 unrelated unit still passes) / restored PASS 5: [red](pass-2/mutation-208-N6-red.log), [restored](pass-2/mutation-208-N6-restored.log) |

An initial N2 unit selection matched no individual test; its logs are retained with `initial-no-match` suffixes and are not counted as a mutation result. The corrected selection above names the actual test and produces the expected assertion failure and restored pass. The whitespace-only fixes are validated by the historical failing cumulative gate, current passing gate and content-preservation comparison.

**Final disposition:** all N1–N10 findings are closed, the full command table is green, and **round 11 has converged**. Owner-only live evaluations, production credentials and the eventual push/PR/CI/merge remain release steps for the coordinator/owner, outside this validation task.
