# Operational metrics (OBS-01, #186)

VetScribe exposes Prometheus text-format metrics (exposition 0.0.4) at `GET /api/metrics`. They cover request rate,
latency and errors by route; the PostgreSQL pool and retries; the approval queue; agent jobs; model provider attempts,
latency, tokens and cost by agent; archive backlog; and catalog and snapshot age. Alert rules, SLOs and the on-call
runbook are OBS-03 (#188): [slo-alerts.md](slo-alerts.md) and [on-call-runbook.md](on-call-runbook.md).

## Setup

1. Set `VET_METRICS_ENABLED=true`. Any other value except `false` or empty stops startup. When the flag is off, the
   route is not registered and answers 404 like any unknown API route.
2. Give the scraper its own machine credential with only the `metrics-read` scope. No other scope implies it:
   ```json
   [{ "id": "prometheus", "sha256": "<sha256 of the token>", "permissions": ["metrics-read"] }]
   ```
   A staff member signed in with the `admin` role can also read the page in a browser session.
3. Scrape each replica directly, not through a load balancer. Process counters belong to one process. The `Host`
   header must be one of `ALLOWED_ORIGINS` (the `/api` request guard applies):
   ```yaml
   scrape_configs:
     - job_name: vetscribe
       scheme: https
       metrics_path: /api/metrics
       authorization: { type: Bearer, credentials_file: /etc/prometheus/vetscribe-token }
       static_configs: [{ targets: ["clinic.example:443"] }]
   ```
4. Optional: `VET_METRICS_SOURCE_TIMEOUT_MS` (default 2000) bounds each durable source per scrape.

## Access and audit

| Caller | Result |
| --- | --- |
| `metrics-read` machine client | 200 |
| staff `admin` | 200 |
| other staff, anonymous browser | 403 (or the OIDC 401), and a durable `metrics.read` denial |
| machine client without the scope | 403, a durable `request_guard` denial (`scope`) |
| invalid bearer token | 401 |
| metrics disabled | 404 |

Successful scrapes are not audited, because the page carries no records or identifiers. Refusals are audited.

A `metrics-read` scrape skips the API's readiness middleware, so it still answers during a storage outage. Before any
clinic gauge is read, it still checks that the volume belongs to the configured clinic (the same check the API runs).
That check is shared across scrapes and bounded by `VET_METRICS_SOURCE_TIMEOUT_MS`.

## Metrics

| Metric | Type | Labels | Source |
| --- | --- | --- | --- |
| `vet_http_requests_total` | counter | `method`, `route`, `status` | process |
| `vet_http_request_duration_seconds` | histogram | `method`, `route` | process |
| `vet_db_pool_connections` | gauge | `state` = total, idle, waiting, max | PostgreSQL authority |
| `vet_db_transaction_retries_total` | counter | `reason` = serialization, deadlock | PostgreSQL authority |
| `vet_approval_queue_depth` | gauge | | `pending_approvals` (live rows) |
| `vet_approval_queue_oldest_age_seconds` | gauge | | `pending_approvals.proposedAt` |
| `vet_agent_jobs` | gauge | `state` = queued, running, deferred, drafted, failed, skipped, other | `agent_jobs` (live rows) |
| `vet_provider_attempts_total` | counter | `agent`, `provider`, `outcome` | provider pool |
| `vet_provider_attempt_duration_seconds` | histogram | `agent`, `provider` | provider pool |
| `vet_provider_tokens_total` | counter | `agent`, `provider` | provider usage report |
| `vet_provider_cost_usd_total` | counter | `agent`, `provider` | provider usage report |
| `vet_provider_usage_reports_total` | counter | `agent`, `provider`, `cost` = measured, unavailable | provider usage report |
| `vet_agent_turns_total` (#188) | counter | `source` = chat, intake, other; `outcome` = success, provider_unavailable, tool_limit, agent_error, other | streamed chat and intake turns (they answer HTTP 200 even when the turn fails); known series start at 0 |
| `vet_model_available` (#188) | gauge | | 1 while an evaluated provider's breaker in this process is closed, else 0 (provider pool) |
| `vet_archive_backlog_events` | gauge | | audit chain vs archive checkpoint |
| `vet_archive_backlog_oldest_age_seconds` | gauge | | oldest unarchived audit event |
| `vet_rx_catalog_age_days` | gauge | | active FDA catalog eCFR date (as `/health`) |
| `vet_snapshot_age_seconds` | gauge | | newest snapshot |
| `vet_audit_tracker_keys` (#249, #299) | gauge | | windows held across both alert kinds in this process. Each kind holds at most `VET_AUDIT_TRACKER_MAX_KEYS` (default 10,000), so the total is at most twice the cap |
| `vet_audit_tracker_evictions_total` (#249, #299) | counter | `reason` = expired, capacity | windows evicted across both kinds. When a kind reaches its cap, it reclaims expired windows first, then evicts the window with the earliest last alert, or the oldest touch when none has alerted |
| `vet_metrics_source_up` | gauge | `source` = clinic_binding, database, approvals, jobs, snapshots, archive, catalog, models | this scrape |

The tool anomaly tracker (#249) bounds its memory: each tool call evicts up to 32 expired windows from the
oldest-touched end, and each scrape runs one more such sweep, so a quiet process drains too. A window keeps at most
`threshold + 1` stamps. Session ids are never labels. The MCP server has no scrape, so it reads the same `VET_AUDIT_*` settings and runs
one such sweep per `VET_AUDIT_WINDOW_MS` on an unref'd timer (#302).

The durable gauges are read on every scrape. Each source runs one read transaction and one aggregate (`count`/`min`
with `GROUP BY`; rows are never listed into the process), and each has its own timeout. Scrape no more often than every
15 s.

## Missing values

A measured zero is printed as `0`. When a value cannot be measured, no sample is printed; the `# HELP` and `# TYPE`
lines remain. Alerts should use `absent()` or `vet_metrics_source_up == 0`, not `== 0`, to detect missing values.

| Case | What you see |
| --- | --- |
| A source failed or timed out | `vet_metrics_source_up{source="…"} 0` and that source's gauges are missing |
| The volume is not verified for the configured clinic (misbound, unbound or binding check failed or timed out) | `clinic_binding` 0; no clinic gauge is read (approvals, jobs, snapshots, archive and the database pool are all 0 or absent); process counters and catalog age are still reported |
| SQLite storage | no `vet_db_*` samples and no `database` source (no pool and no retries) |
| PostgreSQL storage closed (shutdown) or failed to open (#236) | `database` 0 and no `vet_db_*` samples; the pool figures come from the configured authority's one pool and never open another |
| No clinic bound (`VET_CLINIC_ID` unset), or no archiver has run (no checkpoint) | no `vet_archive_*` samples and no `archive` source |
| No snapshot yet | `vet_snapshot_age_seconds` missing (`snapshots` source up) |
| Empty approval queue, or only proposals saved before this release (no `proposedAt`) | depth is printed and the oldest age is missing |
| No active catalog yet (database catalog mode before start-up finishes) | `catalog` source 0 and the age is missing |
| Provider reports no usage | no token or cost increment and no usage report |
| Provider reports tokens but no cost (no pricing) | tokens counted, `cost="unavailable"`, no cost added |
| Provider never called | provider families declared, no samples |
| No provider pool (before HA-10 wiring, some tests) | no `vet_model_available` sample and no `models` source |

## Label rules (no identifiers)

- `route` is the registered Express route template, for example `/api/patients/:id/contact`. It is never the raw path
  or query string. A request that matched no route is `unmatched`. A template that is not route-shaped is `invalid`.
  After 256 distinct templates, further ones share `other`.
- `method` is one of GET, HEAD, POST, PUT, PATCH, DELETE or OPTIONS, otherwise `OTHER`. `status` is a code from 100
  to 599, otherwise `other`.
- `agent` is an agent registry id, otherwise `other`. `provider` is a configured provider id of the form
  `^[a-z0-9][a-z0-9_-]{0,31}$`, up to 16 of them, otherwise `other`. `outcome` is `success` or a closed failure
  reason (`timeout`, `server_error`, `rate_limited`, `connection`, `validation`, `refusal`, `error`), otherwise
  `unknown`.
- Patient, owner and staff identifiers, session ids, prompts, record values, tokens and exception text never appear
  in labels or values. Tests check this with synthetic identifiers and malformed requests
  (`test/obs01-metrics-*.test.js`).
