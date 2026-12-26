# Plan: #188 OBS-03 SLOs, alert rules and an on-call runbook

## Approach
Independent rule, config, probe and runbook files on top of the OBS-01 scrape. Metric changes are limited to the
signals the rules need (round plan: "#188 owns rules and runbooks, with metrics changes limited to signals needed").

## Components
| File | Change |
| --- | --- |
| `scripts/generate-slo-rules.js` (new) | Generates `deploy/prometheus/rules/vetscribe-slo.rules.yml` from the ADR targets: SLI recording rules (5m–1d), multi-window burn alerts for availability and three latency SLIs, low-traffic and no-data alerts, synthetic probe and model alerts. `--check` mode. Exports `SLO_RULES_FILE`, `RUNBOOK_BASE_URL`, `generateSloRules()`. |
| `deploy/prometheus/rules/vetscribe-ops.rules.yml` (new) | Clinic-wide gauge recording rules (`max without (instance, pod)`), approval, draft job, archive, catalog, snapshot, source-health, audit chain, probe, TLS and credential alerts. |
| `deploy/prometheus/tests/*.test.yml` (new) | `promtool test rules` unit tests. |
| `deploy/prometheus/prometheus.example.yml`, `ops-probe.example.json`, `credential-inventory.example.json` (new) | Installation examples. |
| `lib/opsProbe.js`, `scripts/ops-probe.js` (new) | External probe (job `vetscribe-probe`): readiness, existing verification commands, certificate and credential expiry; strict config; bounded labels; `/metrics` or `--once`. |
| `lib/metrics.js` | `le="0.3"` HTTP bucket; `vet_agent_turns_total{source,outcome}` (`observeAgentTurn`, series pre-initialised at 0); `vet_model_available` via a `models` source and `modelAvailability(status)`. |
| `server.js` | Two lines: `runTurn` records the turn outcome; the scrape passes `models`. No header middleware (#191) or scheduler (#179) lines. |
| `docs/devops/slo-alerts.md`, `docs/devops/on-call-runbook.md` (new) | Install, SLI scope, thresholds, probe inputs, inventory, failure behaviour, verification; per-alert sections with three first checks. Pointer from `metrics.md`. |
| `test/helpers/prometheus.js` (new), `test/helpers/stubProvider.js` | promtool / disposable Prometheus runner; optional fixed stub port. |

## Interfaces
- `metrics.observeAgentTurn({ source, outcome })`: source ∈ chat, intake (else `other`); outcome ∈ success, provider_unavailable, tool_limit, agent_error (else `other`).
- `collectOperationalGauges({ ..., models })`: `models()` → `{ available }`; source `models`; `vet_model_available` 1/0, missing when the source fails or no pool.
- `parseProbeConfig(json)`, `parseCredentialInventory(json)`, `certificateExpiryFromPem(pem)`, `createOpsProbe({ config, now, runCommand, fetchStatus, readText, tlsExpiry })` → `{ runDue, exposition }`, `startProbeServer({ probe, host, port })`.

## Test strategy (constitution II/III)
- Unit: promtool rule tests (boundaries, fast/medium/slow burn, 4xx exclusion, streamed turn failures, low traffic, no data, duplicate gauges, transient source down, expiry); node unit tests for the generator, metric additions and the probe.
- Integration: `promtool check rules`; a real Prometheus 3.5 loads both rule files and scrapes two in-process replicas over one SQLite authority plus the in-process probe (running the real `scripts/restore.js verify`); recorded series, non-doubled gauges, rule health and runbook links.
- End-to-end: spawned `server.js` with stub providers and spawned `scripts/ops-probe.js`; a real Prometheus with the real rules (only `for:` shortened) sees alerts fire and resolve.

## Risks
- Docker is needed for promtool/Prometheus when `promtool` is not installed; tests skip with a reason otherwise.
- The Prometheus test container uses host networking on Linux (loopback scrape, allocated loopback listen port, no `-p`) and `host.docker.internal` with a `127.0.0.1` publish on Docker Desktop (`prometheusNetworkPlan`, unit-tested).
- Breakers close only on a successful call, so `VetScribeModelsUnavailable` resolves when AI is next used (documented).
