# Converge: #188 OBS-03 SLOs, alert rules and an on-call runbook

## Analyze (spec ↔ plan ↔ tasks)
- Every criterion (I1, I2, AC1a, AC1b, AC2, F1, F2) has at least one task and test (table below). No task without a criterion.
- Terminology is consistent across the spec, rules and docs: job `vetscribe`/`vetscribe-probe`, severity `page`/`ticket`, SLI names `availability`, `read_latency`, `mutation_latency`, `mutation_latency_p99`.
- Found and fixed during analysis and tests:
  - The read target (300 ms) had no histogram bucket. Added `le="0.3"`. Prometheus 3 stores `le="1"` as `"1.0"`, so the p99 rule matches both.
  - Counter series created mid-burst hide their first increments from `rate()`. The new turn counter is pre-initialised at 0, and the e2e spreads traffic across scrapes.
  - The pool's `status().available` turns true again after the 15 s backoff even while providers are still down. `vet_model_available` therefore counts only closed, evaluated breakers (`modelAvailability`).

## AC → test
| Criterion | Unit | Integration | End-to-end |
|---|---|---|---|
| I1/AC1a availability and latency burn, 4xx scope, low traffic, no data, distinct read/mutation thresholds | `vetscribe-slo.test.yml`: fast burn fires and resolves; 4xx and scrapes excluded; 4xx not counted as success; medium and slow; low-traffic floor; no target up and none configured; read vs mutation vs p99 with model-time routes excluded. Node: generator = committed file, `le="0.3"` bucket | real Prometheus: `sli_requests`, `availability_error_ratio` (0 with a 403 present), `latency_slow_ratio{sli="read_latency"}` from real counters and histograms; every rule healthy | `VetScribeAvailabilityBurnFast` fires from real traffic plus failed turns; `VetScribeMetricsAbsent` and `VetScribeSyntheticProbeFailing` stay quiet |
| F1 streamed AI failures and model unavailability | turn failures burn the budget and fire `VetScribeAgentTurnsFailing`; model gauge page and resolve. Node: turn vocabulary and zero series, model gauge and breaker derivation | `vetscribe:model_available:max` = 1 from the real pool | six chats with both stubs down answer HTTP 200 with an `error` event; `vet_agent_turns_total{outcome="provider_unavailable"}` > 0; `VetScribeModelsUnavailable` and `VetScribeAgentTurnsFailing` fire; providers return, a chat is served and the model alert resolves |
| I1/AC1b clinic and probe thresholds, inputs, no identifiers, replicas not summed | `vetscribe-ops.test.yml`: duplicate gauges = max (1800 s not overdue), 1801 s and 4 h; failed jobs rise/clear and ≥ 10; archive, catalog and snapshot boundaries; transient and single-replica source down; audit chain failed, stale and missing; other check failed; probe absent; TLS 14 d boundary, 3 d, unreadable; credential expiring and expired; invalid inventory. Node: strict config, inventory refuses `secret`/`value`, PEM expiry, exposition without URLs, paths, argv, errors or secrets | two replicas over one authority: `sum(vet_approval_queue_depth)` = 2, recorded max = 1; failed job, snapshot, catalog and oldest age recorded; the real `scripts/restore.js verify` passes through the probe; certificate and credential expiry recorded | approval overdue, audit chain failed (corrupt volume), TLS (1-day certificate) and credential (2-day inventory) alerts fire, then resolve after expiry, a healthy volume, a renewed certificate and a renewed inventory; no synthetic identifier, path or argv in either exposition |
| I2/AC2 each alert links to a section with three checks; install, jobs, thresholds, failure behaviour, local verification | – | every loaded alert has `severity`, `summary` and a `runbook_url` whose section exists, names the alert and lists exactly three first checks. A mutation (renamed heading) fails the test | the real rule files are loaded as installed (only `for:` shortened; asserted line by line) |
| F2 no pool counters; transient source down | source-down tests above; no rule references `vet_db_*` | – | – |

## Results
- Targeted: 12/12 pass (unit 10, integration 1, end-to-end 1); promtool rule tests SUCCESS for both files; `promtool check rules`: 68 + 33 rules. See `evidence/green.log`.
- Regression: OBS-01 metrics, HA-09, HA-10, runbook, docs, Docker-ignore, dependency, audit-gate and workflow tests: 110 pass, 0 fail, 5 skipped (PostgreSQL-only; no `VET_PG_TEST_URL` here).
- Red evidence: `evidence/red.log`, taken before implementation: modules and rule files missing.
- `node scripts/audit-gate.js`: no findings. `git diff --check`: clean.
- Not run here (Codex): full `npm test`, PostgreSQL-backed suites, browser, Docker image and archive suites.

## Decisions and notes
- **Metrics changes are limited to three signals.** The `le="0.3"` bucket, `vet_agent_turns_total` (recorded in `runTurn`) and `vet_model_available` (a scrape-time `models` source). `server.js` changes are two touch points: `runTurn` (about line 302) and the scrape (about line 475). Neither touches #191's header middleware or #179's scheduler.
- **Upload confirm.** `POST /api/upload/confirm` also streams 200 with an `error` event when a commit fails. That is a storage failure, not an AI turn, so it is not counted in `vet_agent_turns_total`. Storage outages still surface through `/readyz` (synthetic probe) and 503s on other routes. This is a known gap if confirm alone fails.
- **Model recovery needs one served turn.** A breaker closes only after a successful trial call, so `VetScribeModelsUnavailable` resolves when a chat or intake next succeeds. The runbook says so.
- **Audit chain.** The recommended `audit_chain` command is `scripts/archive.js verify` (signatures, batch hashes and hash chain). The tests use the existing `scripts/restore.js verify` on synthetic volumes, because archive verify needs object storage. Both are existing commands.
- **Latency SLI.** It includes 4xx and 5xx responses, because the OBS-01 histogram has no status label. This is documented.
- **E2E time compression.** Only `for:` durations are changed, and the test asserts this. Burn-alert resolution over long windows is proven by the promtool tests with synthetic time.
- **Linux runners.** All fixtures bind `127.0.0.1`. On Linux the Prometheus test container runs with `--network host`, scrapes `127.0.0.1` and listens on an allocated loopback port with nothing published; on Docker Desktop it scrapes `host.docker.internal` and publishes 9090 on `127.0.0.1` only. `prometheusNetworkPlan` selects this (`VET_PROMETHEUS_NETWORK`, `VET_PROMETHEUS_HOST` override) and a unit test covers both command lines. Without Docker or promtool, the tests skip and give the reason.
- **Test helper change.** `test/helpers/stubProvider.js` gains an optional fixed `port`, so the e2e can bring providers back. It is backwards compatible.
