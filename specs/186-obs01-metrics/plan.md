# Plan: #186 OBS-01 operational metrics

## Components
| File | Change |
| --- | --- |
| `lib/metrics.js` (new) | `createMetrics()` recorder (counters, histograms, label sanitisation, bounded series), `renderExposition()`, `collectOperationalGauges()` for durable sources with timeouts, `metricsEnabled(env)`, `METRICS_SCOPE`. Process default `metrics`. |
| `server.js` | `metrics` option on `createApp`; an HTTP middleware that records each finished response by registered route template; the `GET /api/metrics` route (only when enabled) with admin / `metrics-read` authorization and audited denials. Separate from the scheduled code that #179 owns. |
| `lib/requestGuard.js` | new explicit machine scope `metrics-read`. |
| `lib/storage/postgresAuthority.js` | `retryTransaction(..., onRetry)`; `authority.metrics()` → `{ pool: { total, idle, waiting, max }, retries: { serialization, deadlock } }`; `tx.stateStats`. |
| `lib/storage/sqliteAuthority.js` | `tx.stateStats`. |
| `lib/storage/authorityPort.js` | document `stateStats` (optional for doubles). |
| `lib/approvalGate.js` | stored proposals carry `proposedAt`. |
| `lib/agents/providerPool.js` | optional `metrics`; per-attempt observation with agent, provider, reason, duration and usage. |
| `lib/agents/failoverSession.js` | passes the attempt's assistant usage (`context.usage`) back to the pool. |
| `lib/agentSession.js` | process pool gets the process recorder. |
| `.env.example`, `docs/devops/metrics.md`, `docs/devops/production-runbook.md` | setup, scrape config, metric list, missing-value semantics. |

## Interfaces
- `tx.stateStats(table, { now, groupBy = null, oldest = null })` → `{ total, oldest, groups: { [value]: count } }`. `groupBy` ∈ {`status`}, `oldest` ∈ {`proposedAt`, `queuedAt`}; any other field throws. Counts live rows (`expires_at > now`).
- `metrics.observeHttp({ method, route, status, durationMs })`, `metrics.observeProviderAttempt({ agent, provider, outcome, durationMs, usage })`.
- `collectOperationalGauges({ authority, store, clinicId, catalog, timeoutMs, now })` → sample list plus per-source up.

## Metric families
| Family | Type | Labels |
| --- | --- | --- |
| `vet_http_requests_total` | counter | `method`, `route`, `status` |
| `vet_http_request_duration_seconds` | histogram | `method`, `route` |
| `vet_db_pool_connections` | gauge | `state` (`total`, `idle`, `waiting`, `max`) |
| `vet_db_transaction_retries_total` | counter | `reason` (`serialization`, `deadlock`) |
| `vet_approval_queue_depth` | gauge | — |
| `vet_approval_queue_oldest_age_seconds` | gauge | — |
| `vet_agent_jobs` | gauge | `state` (`queued`, `running`, `deferred`, `drafted`, `failed`, `skipped`, `other`) |
| `vet_provider_attempts_total` | counter | `agent`, `provider`, `outcome` |
| `vet_provider_attempt_duration_seconds` | histogram | `agent`, `provider` |
| `vet_provider_tokens_total` | counter | `agent`, `provider` |
| `vet_provider_cost_usd_total` | counter | `agent`, `provider` |
| `vet_provider_usage_reports_total` | counter | `agent`, `provider`, `cost` (`measured`, `unavailable`) |
| `vet_archive_backlog_events` | gauge | — |
| `vet_archive_backlog_oldest_age_seconds` | gauge | — |
| `vet_rx_catalog_age_days` | gauge | — |
| `vet_snapshot_age_seconds` | gauge | — |
| `vet_metrics_source_up` | gauge | `source` (`database`, `approvals`, `jobs`, `archive`, `catalog`, `snapshots`) |

## Label controls (AC2)
- `route`: the Express route template (`req.baseUrl + req.route.path`), checked against a template pattern; no matched route → `unmatched`. At most 256 distinct templates (beyond: `other`).
- `method`: GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS, else `OTHER`. `status`: a 3-digit 100–599 code, else `other`.
- `agent`: agent registry ids, else `other`. `provider`: configured provider ids matching `^[a-z0-9][a-z0-9_-]{0,31}$`, at most 16, else `other`. `outcome`: `success` or a closed failure reason, else `unknown`.
- Label values are escaped per the exposition format even though the vocabularies exclude `"`, `\` and newlines.

## Risks
- Scrapes queue behind writes on the authority's in-process queue: each source has a timeout and reports `source_up 0`.
- Integration owner: #179 also edits `server.js`; this change adds a middleware near the top of `createApp` and one route block, and touches nothing scheduled.
