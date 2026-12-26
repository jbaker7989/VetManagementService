# Converge: #214 HA-10 provider failover with eval gating

## AC → test
| AC | Unit (`test/ha10-provider-pool-unit.test.js`) | Integration (`test/ha10-provider-failover-integration.test.js`) | End-to-end / Docker |
|---|---|---|---|
| AC1 failover on timeout/5xx/429/connection, not 4xx/refusal; restart the turn; budget | "K1 errors", "K1 candidates … run() fails over", "K1 run: a 4xx validation error or a refusal", "K1 run: a final attempt error", "K1 run: the request time budget" | "the primary times out and the turn completes on OpenAI" (one user message, no half-finished attempt in history) | e2e: kill the first provider, chat still answers |
| AC2 eval gating (clinical, rx, none; prod vs dev) | "K2: an unevaluated model is never a candidate", "K2: development may use an unevaluated first model", "K2: an evalSuite \"none\" agent", "K2: eligibility results are cached", "K2 clinical: only a complete, passing, live report…" | "an unevaluated OpenAI model is never selected", "an Rx consultation fails over only to a model with its own passing Rx report" | e2e: failover model's report recorded via `scripts/eval-record.js`; a missing report is refused |
| AC3 per-provider breaker, backoff, half-open, recovery | "K1 breaker: opens after 5 consecutive…", "…doubles the backoff up to 5 minutes", "…more than 50% of at least 10 calls" | "after the primary recovers its breaker goes half-open, then closed" | — |
| AC4 all down: public unavailable error; approvals and deterministic screens work; status | "K1 all down", "K2 …" (status `not_evaluated`, `available: false`) | "an unevaluated OpenAI model is never selected" (ProviderUnavailableError) | e2e: both down → unavailable message; a pending proposal is approved and saved; `/api/patients` and `/health` work. Docker: unavailable message, `/health` 200 |
| AC5 failover log, all-down log and alert, served model in run metadata | "K1 candidates" (log fields), "K1 all down" (one alert, one log), "AC5: run metadata accepts…" | "the primary times out…" (`servedModel`) | e2e: log lines without patient data or provider text, one `agent_providers_down` outbox row, `workflow.run_end` `provider`/`model`, reason `provider_unavailable` |
| AC6 tests inject outages | all of the above (stub provider servers on 127.0.0.1, no paid call) | | `test/docker/ha10-providers.docker.test.js` |
| AC7 config, keys, docs | "K1 config", "K1: with no model configured…" | | Docker: a malformed list stops startup; runbook section, ADR row, `.env.example` |

## Decisions and notes
- `candidates()` and `status()` are async (they read recorded reports, cached 30 s); #185 was told by the coordinator. `status()` also returns `failovers` (a count), additive to K1's shape.
- Timeout = a stall of `VET_AGENT_STALL_TIMEOUT_MS` (default 30 s) with no model event while no tool runs; registry budgets (Rx 180 s, specialists 120 s) stop further candidates.
- A write tool in an attempt makes its failure final: no repeat on another model, so no second proposal. Read-only tools do not.
- 401/403 do not fail over (K1 lists only timeout, 5xx, 429, connection).
- pi's transient auto-retry is cancelled per retry (`abortRetry`) when another model can serve. `setAutoRetryEnabled` was rejected: it writes `agent-home/settings.json`, which is in the Rx behaviour digest. The integration test asserts the file is unchanged.
- With no model configured at all, sessions keep pi's default model (unchanged).
- The clinical behaviour digest covers `agent-home/AGENTS.md`, `agent-home/brain/*`, the clinic `agent.json`, `agent-home/settings.json`, `lib/tools.js`, `lib/schema.js`, `lib/modelViews.js`, `lib/agents/tools.js`, `lib/agents/budget.js`. Session lifecycle and model selection are excluded (the report records its model).
- Stored clinical evidence is compact (per-case counts and flags, no field names or values) to fit the 64 000-character agent-message limit; it is re-checked against the current suite, thresholds and behaviour on every eligibility read.
- This release changes `lib/agentModel.js` and `lib/rxAgent.js`, both in the Rx behaviour digest, so existing Rx reports no longer match: the runbook upgrade step says to record new ones.
- The alert outbox needs a clinic id; an unbound local clinic records `""`.
- A chat failover restarts the turn; text already streamed from the failed attempt stays on screen ahead of the restarted answer (no UI change in this item).
- Eval sessions (`lib/eval/worker.js`) call their model directly (`removeFailover`), so an evaluation always measures the model it names.

## Files outside the plan's list (coordinator-approved, msg_cc2de40ef608)
- `scripts/eval.js`: live clinical reports get `suite`, `id`, `suiteSha256`, `behaviorSha256`, `sha256` from `lib/eval/clinicalReport.js` (replay output unchanged, verified: no `suiteSha256` in the replay report); the Rx live check accepts any configured model.
- `lib/rx/enablement.js`: `isEligible(model)`; the clinic switch and CLI-only recording are unchanged.
- `lib/auditEvents.js`: `provider` and `model` metadata keys (pattern-checked ids), reasons `provider_unavailable` and `not_evaluated`.
- `lib/workflowAudit.js`: `endRun` passes `served` through.
- `lib/archive/alerts.js`: `agent_providers_down` (critical).

## Results (2026-12-26, head 5926afd plus this file)
- Red: `evidence/red.log`. The 3 new test files failed (modules missing) before implementation (commit f1d4ae8).
- `npm test -- --test-concurrency=2` with PostgreSQL 16 (`vet-pg-r11-214`, generated password, not committed): **1470 tests, 1470 pass, 0 fail**.
  - An earlier run at concurrency 4 had 4 failures. Two were fixed in code: the no-model case and the integration stall headroom. `cycle2-lease` and `mcp-approval` are timing tests this item doesn't touch, and they passed when rerun alone.
- New tests: unit 17/17, integration 4/4, e2e 1/1.
- `npm run test:eval -- --replay`: PASS, capture 100.00%, safety 100.00%, 36 cases. The replay report has no new fields.
- `npm run test:eval -- --suite rx --replay`: PASS, 24 cases.
- `npm run test:docker`: **29 tests, 29 pass**, including `ha10-providers.docker.test.js`. That test failed once: its root-owned `/tmp/pi` stopped pi opening its credential store. The test setup was fixed.
- `npm run test:browser`: not run. This item changes no UI.

## Fix round (Codex round 11 validation N1, N3), branch r11/fix-214 from b6667e9
- **N1 (important):** `.github/workflows/deploy.yml` now passes `VET_AGENT_MODELS: ${{ vars.VET_AGENT_MODELS }}`.
  - It's validated before SSH: comma-separated `provider/model-id` in the app's grammar, at most 2000 characters, with no space or character that Compose would interpolate or quote.
  - It travels v-prefixed and base64-encoded as the seventh remote argument, and is in the managed `keys` list. Every older Compose form of the line is replaced, and the other-key retention check covers it.
  - It's written only when set. Unset, it writes no line and removes old ones, so the legacy pair serves.
  - Test: `test/workflows.test.js` "#214 N1 deploy passes, validates and writes vars.VET_AGENT_MODELS". The runbook's variable table and managed-settings paragraph name it.
- **N3 (nit):** with no configured model in production, `installFailover` keeps its wrapper and the pool refuses every turn with `PROVIDER_UNAVAILABLE`, reason `no_model`. That's logged once and alerted once, and the runtime default model is never prompted. Development keeps pi's default model and now logs one warning.
  - Tests: unit "#214 N3 production: with no model configured…" and "K1 development: with no model configured…".
- Red: `evidence/red-fix.log` (3 failing tests), committed before the fix (f83ba97).
- Results:
  - `npm test -- --test-concurrency=2` with PostgreSQL 16: **1558 tests, 1551 pass, 7 fail**. All 7 fail identically at b6667e9 without these changes. They are Codex's N4 and N5 (`ha09-provider-outage-integration`, #185) and N6 (`mcp-bulk-sensitive-updates`, #208/#88), outside this item.
  - Both eval replays: PASS (clinical 36 cases, capture and safety 100%; Rx 24 cases).
  - `npm run test:docker`: 29/29.
  - `actionlint` (with shellcheck): clean.
  - `git diff --check origin/main...HEAD` on this item's files: clean.
