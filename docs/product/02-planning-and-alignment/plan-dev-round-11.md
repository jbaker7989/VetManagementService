# Development plan, round 11 (AI availability and safety): #214, #185, #208, #88, #74

**Date:** 2026-12-26 · **Base:** `main` at 16d0db9 (round 10 merged, PR #215) · **Total:** 20 points
**Source:**
- the HA-01 ADR targets (99.99% for the whole service, AI included);
- the product owner's decisions on #214 (second provider: the OpenAI API; built in round 11, first, with #185);
- the gap analysis "before any real clinic data" list.

| Order | Issue | Title | Type | Pts | Worker |
|---|---|---|---|---|---|
| 1 | #214 | HA-10: AI features at 99.99% through model provider failover | Story, P1 | 8 | Claude A |
| 2 | #185 | HA-09: Model provider resilience for agent work | Story, P2 | 5 | Claude B |
| 3 | #208 | DEP-03: Remove `VET_MCP_DIRECT_WRITES` | Story, P1, security | 2 | Claude C |
| 4 | #88 | Bug: bulk upload preview hides field changes (can mark pets deceased) and confirm applies a stale plan | Bug, P2 | 3 | Claude D |
| 5 | #74 | Bug: Ask Rx is allowed for patients recorded as deceased | Bug, P2 | 2 | Claude E |

## Why these

**#214 comes first, by the product owner's decision.**
- The AI features are the largest gap in the 99.99% target.
- #214 owns provider failover and the rule that only evaluated models can serve.

**#185** is built alongside #214, as decided.
- It owns what happens when *no* provider can serve: the chat message, and draft jobs deferred instead of failed.
- Its dependencies:
  - **#184:** #214 writes the fault-injection tests both stories need, so #184 stays a later story for the full outage contract.
  - **#59:** #185's criteria don't use run budgets or cost, so it isn't blocked.
  - **#185's third criterion** (an optional secondary provider, used only with its own passing evaluation) is delivered by #214. #185 cites it and adds no second mechanism.

**#208** is unblocked by #190.
- Round 10 refuses direct MCP writes in production.
- This removes the bypass entirely, and it's on the "before any real clinic data" list.

**The bugs** are the two open clinical-safety bugs on paths this round touches.
- **#88:** a spreadsheet upload can quietly mark pets deceased, change dose-driving weights, or create duplicate patients.
- **#74:** Ask Rx runs for a deceased patient, which fits the round's Ask Rx work in #214.

## Roles
- **Claude developer workers (A–E):**
  - One per item, all five **in parallel**, each in its own Git worktree from `main` after round 10.
  - Each develops its item test-first with an SDD folder. The tests are part of the story.
- **Codex validator:**
  - Merges the five branches onto `r11/integration` in the order above.
  - Executes every test suite.
  - Reviews the whole change for bugs and edge cases.
  - Reports findings by severity; it doesn't rewrite features.
- **Claude coordinator:**
  - Routes findings back to the developer who owns them, and has Codex re-merge and re-validate.
  - When everything is green: pushes, opens the PR, waits for CI, merges, ticks the criteria, and closes the issues with evidence.

## How every developer works (SDD + TDD)
These are the same rules as round 10 (`plan-dev-round-10.md`, "How every developer works"), with these changes:

1. **Base:** `origin/main` (16d0db9). Use the branch name `r11/<issue>-<slug>`.
2. **Spec folder:** `specs/<issue, three digits>-<slug>/`, containing:
   - `spec.md`, `plan.md`, `tasks.md` and `converge.md`;
   - `evidence/red.log` with the failing tests, recorded before implementing.
3. **Green before reporting:**
   - `npm test` with a throwaway PostgreSQL 16 container named `vet-pg-r11-<issue>`, using a generated password that is never committed;
   - both eval replays;
   - `npm run test:browser` for UI changes (set `QA_CHROME`);
   - `npm run test:docker` for #214 and #208.
4. **Production mode is now the default** (#190). Tests that start the server use `test/helpers/serverEnv.js`, and in-process tests get development mode only under the Node test runner.
5. **Error text:** user-facing and model-facing errors go through `lib/publicError.js` (#87). New deliberate messages carry `expose: true` and contain no record values.
6. **Clock:** new expiry, lease or retry decisions on stored state use the transaction's `t.now()` (#178).
7. **No paid model calls.**
   - Development and CI use stubbed providers only.
   - Live evaluation against OpenRouter or OpenAI is an owner step after merge. It needs keys the owner adds, and no worker reads or sets them.
8. **Unchanged from round 10:**
   - edit only your item's listed files, and ask before touching others;
   - one local commit series ending with the `Co-Authored-By` line;
   - no push, PR or GitHub changes;
   - never print `.env`, touch `agent-home/memory/*.json`, or commit a password.
9. **Shared files this round:**
   - `server.js`: #214, #185, #88 and #74.
   - `lib/agentSession.js`: #214 and #185.
   - `public/app.js`: #88, #74 and #185.

   Keep edits small and local.
10. **Known flake:** `test/durable-state-integration.test.js` (a 50 ms timer, round 10's N11) can fail under heavy load. Rerun it alone and report both runs. Don't change it unless your item touches it.

## Shared contracts

**K1: Provider pool (#214 owns; #185 consumes).**
- New `lib/agents/providerPool.js` exports `createProviderPool({ env, store, now, diagnostics })`, which returns:
  - **`candidates(agentId)`:** the ordered list of `{ provider, id }` models this agent may use right now. These are configured and eligible under K2, and their provider isn't open-circuit.
  - **`run(agentId, attempt)`:** calls `attempt(model)` for each candidate in order, within the request's time budget.
    - It fails over on a timeout, a 5xx, a 429 or a connection error. It doesn't fail over on a 4xx validation error or on a model refusal.
    - Each outcome is recorded.
  - **`status()`:** `{ providers: [{ provider, state: "closed"|"open"|"half-open", since, reason }], available: boolean }`, value-free.
- When no candidate can serve, `run` throws `ProviderUnavailableError`, with code `PROVIDER_UNAVAILABLE` and `expose: true`, and the message "The assistant is unavailable right now; nothing was sent to a model." It's added to the `PUBLIC_CODES` allowlist.
- **Circuit breaker, per provider:**
  - It opens after 5 consecutive failures, or when more than 50% of at least 10 calls fail within 60 s.
  - While open, it retries with backoff from 15 s, doubling up to 5 minutes, as half-open: one trial call.
  - It closes after the trial succeeds.
  - Breaker state is per process. It's an availability hint, not a clinical decision, so it doesn't need the database clock.
- **Configuration:**
  - `VET_AGENT_MODELS`: an ordered, comma-separated `provider/id` list, for example `openrouter/<model>,openai/<model>`.
  - When it's unset, the existing `VET_AGENT_PROVIDER`/`VET_AGENT_MODEL` pair is a one-item list, so nothing changes for existing deployments.
  - `OPENAI_API_KEY` is handed to the runtime for the `openai` provider, as `OPENROUTER_API_KEY` is for `openrouter`.
  - Add both to `.env.example`, with no values.
- **#185** builds against K1 using a stub with this exact interface (`test/helpers/providerPoolStub.js`, owned by #185). Codex merges #214 first and removes the stub's duplication if the real pool covers it.

**K2: Eval-gated model eligibility (#214 owns).**
- A model is eligible for an agent only if there's a recorded, passing, live evaluation report for that agent's suite and that exact `{ provider, id }`, bound to the current behaviour digest:
  - **`rx`:** the existing #156 rule, `lib/rx/enablement.js`.
  - **`clinical`:** a new `recordClinicalReport`, with the same evidence checks: capture and safety at thresholds, the suite hash, case ids and the behaviour digest. It's recorded only through a trusted CLI command (`npm run eval:record -- --suite clinical|rx <report>`), never over HTTP.
- An agent whose `evalSuite` is `none` (the draft agents, until #163 and #167) never fails over. It uses only the first configured model, so #185 defers its jobs when that model is unavailable.
- **Production mode:** the clinic and intake agents serve only from eligible models.
  - **Before upgrading,** an existing deployment records a live clinical report for its current model. Put that step in the runbook's upgrade section.
  - **Without one,** chat and intake show the K1 unavailable message, and an admin sees why (`status()` reason `not_evaluated`).
- **Development mode** may use an unevaluated first model, and logs a warning saying so.

**K3: All-down behaviour (#185 owns).**
- **Chat, intake and Ask Rx:** they catch `ProviderUnavailableError` and show its message, with an NDJSON `type: "error"` carrying the code.
  - Deterministic screens and approvals are untouched.
  - The UI shows a non-blocking banner while `GET /api/agents/status` (admin and staff, value-free) reports `available: false`. Add a `ROUTE_INVENTORY` entry.
- **Draft jobs:** when the provider isn't available, a job moves to a new `deferred` state instead of using up an attempt.
  - `deferred` doesn't count toward the 3 attempts.
  - It resumes when `candidates()` is non-empty again, checked on the job worker's existing interval.
  - Deferral time uses `t.now()`.
  - Deferred jobs still go stale at 24 hours, and still go stale when their source fields change.
  - Both adapters and the contract suite cover the new state.
- **Audit:** `agent.provider_unavailable` and `agent.job_deferred`, value-free, with reason codes.

## Stories

### #214 HA-10: Model provider failover with eval gating (Claude A, 8 pts)
Implement K1 and K2.

**Wire the pool into:**
- the clinic chat and intake sessions (`lib/agentSession.js`, `lib/agentModel.js`);
- the Rx agent (`lib/rxAgent.js`);
- the specialist sessions (`lib/agents/specialistSession.js`).

**How a failover works mid-session:**
- A failover inside a chat turn starts the turn again on the next model. It doesn't continue the half-finished stream.
- The pending approval state (K3 in round 9) and the one-turn lock make that safe: nothing is saved before staff approve.
- Record which model served each turn in the run's audit metadata (provider and model id only).

**Metrics and logs:**
- A failover logs `provider`, `toProvider` and a reason code.
- An all-down log entry triggers the existing alert outbox (OBS-03, #188, wires the paging later).

**Tests:**
- **Unit:**
  - breaker transitions and backoff;
  - candidate ordering;
  - which errors fail over;
  - eligibility for each suite;
  - an `evalSuite: "none"` agent never fails over.
- **Integration** (stubbed providers, through the real session code):
  - the primary times out and the turn completes on OpenAI;
  - an unevaluated OpenAI model is never selected, even when the primary is down;
  - after the primary recovers, the breaker goes half-open and then closed;
  - an Rx consultation fails over only to a model with its own passing Rx report.
- **End-to-end:** a real `server.js` with two stub provider servers on 127.0.0.1.
  - Kill the first, and chat still answers.
  - Kill both, and chat shows the unavailable message while approvals still save.
- **Docker:** the image starts with `VET_AGENT_MODELS` set, and `/health` stays ready when a provider is down.

**Docs:**
- the runbook: configuration, the upgrade step from K2, and adding a provider;
- the HA-01 ADR's HA-10 row, marked delivered;
- `deprecations.md` is unchanged.

**Files:**
- `lib/agents/providerPool.js` (new), `lib/agentModel.js`, `lib/agentSession.js` (model selection only), `lib/rxAgent.js` (model selection only), `lib/agents/specialistSession.js` (model selection only);
- `lib/eval/` (report recording for `clinical`), `scripts/eval-record.js` (new), `package.json` (script);
- `lib/publicError.js` (the `PUBLIC_CODES` entry only);
- `server.js` (wiring only), `.env.example`;
- `docs/devops/production-runbook.md` (the AI providers section), `docs/devops/adr-ha-01-consistency-and-availability.md` (the HA-10 row);
- tests and test helpers for the stub provider servers.

### #185 HA-09: Agent work pauses and resumes during a provider outage (Claude B, 5 pts)
Implement K3 against the K1 stub.

**Criteria:**
- **Circuit breaker:** satisfied by #214's per-provider breaker. #185 handles the "every breaker open" state.
- **Deferred jobs:** draft jobs are deferred, not failed, and resume within the 24-hour staleness limit.
- **Optional secondary provider:** cite #214. Add a test, run at integration, showing that a draft agent with `evalSuite: "none"` doesn't use the secondary.

**Tests:**
- **Unit:** job state transitions, including the `deferred` state, attempts not consumed, resume, and staleness while deferred.
- **Integration (both adapters):**
  - a job deferred during an outage resumes when the stub reports available;
  - a deferred job whose source visit changes goes stale;
  - a 25-hour outage ends with the job stale, never run late.
- **End-to-end:** closing a visit during an outage queues the job, the UI shows the banner, the job resumes when the provider comes back, and a draft appears.
- **Browser:** the unavailable banner shows, then clears.

**Files:**
- `lib/agents/jobs.js`, `lib/agents/jobRecords.js`;
- `lib/storage/sqliteAuthority.js`, `lib/storage/postgresAuthority.js` and a PostgreSQL migration if the job state needs a schema change. Use `006-agent-job-deferral.sql`, the next free number; `005` is the last on `main`.
- `lib/storage/authorityPort.js`, `test/storage-contract/authority.test.js`;
- `lib/agentSession.js` and `lib/rxAgent.js` (catching `ProviderUnavailableError` only);
- `server.js` (the status route and the NDJSON error mapping only);
- `public/app.js`, `public/agents.js`, `public/index.html` (banner);
- `lib/httpAudit.js` (`ROUTE_INVENTORY`);
- `test/helpers/providerPoolStub.js` (new), tests.

### #208 DEP-03: Remove `VET_MCP_DIRECT_WRITES` (Claude C, 2 pts)
**Changes:**
- Remove the local, unscoped direct-write mode from `agent-home/mcp/server.js`.
  - Every MCP write, including `upsert_patient`, `upsert_visit` and `bulk_intake`, now needs a clinic identity and goes through the approval gate (#78), in every mode.
  - With no clinic identity, writes are refused with a value-free message that names the replacement.
- If `VET_MCP_DIRECT_WRITES` is set, the MCP server logs one clear error at startup naming the replacement, and ignores the variable. Remove the variable from `.env.example`.

**Development and testing:**
- Local development uses clinic-scoped MCP proposals with a local machine credential. Document how in `agent-home/mcp/SKILL.md` and the README's MCP section.
- Update the existing tests that relied on direct-write mode (MCP, #87's public-error e2e test, and #190's production-mode MCP tests) so they cover the approval path, or the refusal, instead.

**Docs:** `deprecations.md`, row 3: status **Removed** in round 11 (the release is the merge commit). Update the README and runbook mentions.

**Tests:**
- every MCP write tool without a clinic identity is refused, in development and in production, and the patient list is unchanged;
- setting the variable logs the error and still refuses;
- clinic-scoped proposals still reach the approval queue.

The eval replays must pass, because this is an `agent-home` change.

**Files:**
- `agent-home/mcp/server.js`, `agent-home/mcp/SKILL.md`;
- `lib/startupChecks.js` (removing the direct-writes production check, now redundant; keep the error log);
- `.env.example`, `README.md` (MCP section), `docs/devops/production-runbook.md` (mentions only), `docs/product/02-planning-and-alignment/deprecations.md` (row 3);
- the tests named above.

### #88 Bug: bulk upload shows field changes and re-plans at confirm (Claude D, 3 pts)
Implement the issue's acceptance criteria.

**Preview (AC1):**
- For each row matching an existing patient, show a before/after diff using `buildDiff` from `lib/approvalGate.js`. Import it; don't copy it.
- Flag high-risk fields: `isActive`, `deathDate`, `weightKg`, and the owner's phone, email and address.
- Field values appear only in the staff preview, which already shows record data. They never appear in logs or audit metadata (field names only).

**High-risk confirmation (AC2):**
- A row with a high-risk change is saved only if staff tick that row's "I've checked these changes" box. Otherwise it's skipped and listed as skipped.
- Marking a patient deceased through a bulk upload is always refused, with "Mark a patient deceased from the patient's record". Reviving one is refused the same way. That's the safer reading of AC2, and it goes in `converge.md`.

**Confirm (AC3):**
- Re-plan every row inside the write transaction, against the current data.
- A row planned as "create" whose patient now exists becomes an update, and its new diff must match what staff confirmed. If it doesn't, the row is rejected as "changed since preview".
- Two rows in one file for the same patient are rejected, both of them, with a message naming the row numbers.

**Tests (AC4):**
- the deceased flag shows as high-risk in the preview, and a bulk deceased change is refused;
- a weight change without the tick is skipped, and with the tick it saves;
- a patient created between preview and confirm gives an update or a rejection, never a duplicate (on both adapters);
- duplicate rows in one file are rejected;
- one browser test covers the diff and the tick boxes.

**Files:**
- `lib/intake.js`;
- `server.js` (the upload and confirm routes only);
- `lib/approvalGate.js` (exporting `buildDiff` only, if it isn't already exported);
- `public/app.js` and `public/index.html` (the upload preview only);
- tests.

### #74 Bug: Ask Rx refuses deceased patients (Claude E, 2 pts)
Implement the issue's acceptance criteria.

**The route:** `POST /api/visits/:id/rx-consultations` returns 409 for an inactive patient, before any agent-to-agent message or model call.
- The response is `{ error: "This patient is recorded as deceased", code: "PATIENT_DECEASED" }`, with `expose: true`.
- The refusal is audited as `rx_consultation`, outcome `denied`, reason `patient_deceased`.

**The UI:** no Ask Rx button for inactive patients. If a stale page sends the request anyway, the 409 message shows.

**The same rule elsewhere:**
- The Rx agent's own patient lookup also refuses an inactive patient, as defence in depth for any other caller.
- A prescription approval for a deceased patient is already governed by the store. Confirm that with a test, and note it in `converge.md`.

**Tests:**
- an active patient gets 200;
- an inactive patient gets 409, with no agent-to-agent rows and no model call (the stub counts calls);
- a patient revived (`isActive: true` again) gets 200;
- one browser test: no button for a deceased patient.

**Files:**
- `server.js` (that route only);
- `lib/rxAgent.js` (the patient check only);
- `public/rx.js` or `public/app.js` (the button condition only);
- tests.

## Validation (Codex)
The process is the same as round 10's "Validation (Codex)".

1. **Integrate:** create `r11/integration` from `r11/plan`, and merge in this order: #214, #185, #208, #88, #74.
   - Replace #185's provider-pool stub with the real pool, where its tests allow.
   - Resolve conflicts in `server.js`, `lib/agentSession.js`, `public/app.js`, `.env.example` and `ROUTE_INVENTORY` by keeping both sides.
2. **Execute** every suite, as in round 10.
   - Also start the real server with two local stub provider servers.
   - Kill the first provider, then both, and record what chat, approvals, an Rx consultation and a draft job do. All synthetic data.
3. **Review**, especially:
   - **Eligibility:** can an unevaluated model ever serve an Rx or clinical turn, through failover, a half-open trial, a restart or a config typo?
   - **Mid-turn failover:** can it repeat a tool call or create two proposals?
   - **Deferred jobs:** can one run after it went stale or after its agent was turned off? Can it loop?
   - **#208:** is any MCP write path left without a clinic identity?
   - **#88:** can a confirm save anything staff didn't see? Can the re-plan race still duplicate a patient on PostgreSQL?
   - **#74:** does any path still reach the Rx model for a deceased patient?
   - **Tests:** spot-check one test per item by reverting its main hunk.
4. **Report** with `worker_done`, in the round 10 format. Commit `specs/round-11-validation/` on `r11/integration`.

## Done
When Codex reports no blocker or important findings and every suite passes:
1. Fill in Results.
2. Tick the criteria on each issue.
3. Push, open the PR and wait for CI.
4. Merge, and close #214, #185, #208, #88 and #74 with evidence.
5. The PR lists the owner steps:
   - add `OPENAI_API_KEY` and `VET_AGENT_MODELS` on staging;
   - record live clinical and Rx reports for each configured model;
   - only then enable failover.

## Risks
- **Gating the clinic agent on a recorded clinical report (K2)** can make chat unavailable after an upgrade that skips the runbook step.
  - Production shows the reason to admins.
  - The PR and runbook make recording the report part of the upgrade.
- **Retrying a turn on another model costs more** and can give a different answer. It's safe because nothing is saved without staff approval, and the served model is recorded.
- **Removing direct writes (#208) changes local MCP use for developers.** `SKILL.md` and the README give the replacement.
- **Four items edit `server.js`.** The edits are kept local, and the merge order is fixed.

## Results
**Developers:** five Claude developer workers built the five items in parallel, test-first, each with an SDD folder under `specs/`.

**Validation:** the Codex validator integrated them onto `r11/integration`, wired #185 to #214's real provider pool, deduplicated the audit reasons, and validated in two passes. Each finding went back to the developer who owned it and was fixed test-first. Full evidence: `specs/round-11-validation/converge.md`.

| Check (final merged head) | Result |
|---|---|
| `npm test` with PostgreSQL 16 (concurrency 2) | 1,561 pass, 0 fail, 0 skipped |
| `npm test` without PostgreSQL | 1,458 pass, 0 fail, 29 skipped (PostgreSQL-only) |
| Browser / Docker / archive | 60 / 29 / 16 pass and 1 skipped |
| Clinical / Rx eval replay | 36 and 24 cases at 100% |
| Real-server outage scenario (two stub providers) | Pass: chat fails over; with both down, approvals save, Ask Rx shows the unavailable message and draft jobs defer without using an attempt |
| `actionlint`, audit gate, `git diff --check origin/main...HEAD` | Pass |
| Story mutation checks | 7 of 7 fail without their fix, and pass restored |

**Findings and fixes:**

| ID | Severity | Item | Finding | Fix |
|---|---|---|---|---|
| N1 | Important | #214 | The runbook documented `VET_AGENT_MODELS` in GitHub, but the deploy never wrote it, so a secondary was never used | `deploy.yml` validates it and writes it as a managed key, with the round 10 hardening |
| N2 | Important | #185 | Ask Rx showed "recommendation log unavailable" during a provider outage | The `PROVIDER_UNAVAILABLE` text is shown; browser test added |
| N3 | Nit | #214 | An empty production model configuration skipped eligibility | Fails closed with reason `no_model` |
| N4, N5 | Nit | #185 | Tests assumed the stub pool | They use the real error type and an explicit `providerPool: null` |
| N6 | Nit | #208 | Fixtures clashed with #88's duplicate-row rule | Independent patients, plus a separate duplicate-file test |
| N7–N10 | Nit | #74, #88, #185, #208 | Trailing whitespace in evidence logs | Stripped |

**Found and fixed during development:**
- **#74:** the store saved new prescriptions for patients recorded as deceased. It now refuses them on every path; history, revert and restore are unchanged.
- **#208:** MCP bulk intake could change an existing patient's weight or owner contact without approval. Those changes now need a staff proposal, matching #88's high-risk fields.

**Owner steps before enabling failover in any deployment:**
1. Add `OPENAI_API_KEY` on the VM.
2. Set `VET_AGENT_MODELS` in the GitHub environment.
3. Record live clinical and Rx eval reports for every configured model (`npm run eval:record`). This release changes the Rx behaviour digest, so Ask Rx needs a new report, and production chat needs a clinical report for its current model.

**Follow-ups:** the pre-existing `durable-state-integration` 50 ms timer flake (round 10 N11) didn't reproduce in this validation. Text already streamed before a chat failover stays on screen.
