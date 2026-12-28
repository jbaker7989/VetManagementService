# On-call runbook: VetScribe alerts (OBS-03, #188)

Every alert in `deploy/prometheus/rules/` links here through its `runbook_url`. Each section names its alerts, says what
they mean, and lists the **first three checks** to make. Thresholds, rule installation and the ops probe are in
[slo-alerts.md](slo-alerts.md). The targets come from [ADR HA-01](adr-ha-01-consistency-and-availability.md): 99.99 %
monthly availability, MTTD ≤ 1 minute, MTTA ≤ 5 minutes, MTTR ≤ 5 minutes.

Severity: `page` wakes someone now; `ticket` is handled the same working day. Acknowledge pages within 5 minutes.

Commands assume the app's host or container (`docker compose -f docker-compose.deploy.yml exec app ...`) and the
clinic's environment (`VET_DATA_DIR`, `VET_STORAGE`, `VET_CLINIC_ID`). `<metrics token>` is the scrape credential
with the `metrics-read` scope; never paste it into a ticket.

## Hidden workflow errors

Service diagnostics identify the operation, the reason category, the error class and a reviewed error code when
available. Use the logged `correlationId` to find any related request, workflow run or proposal in authorized
audit history. Rx failures outside a workflow can be traced by conversation ID in the protected agent-message
history. For storage or provider failures, check the named dependency using its operational metrics.

## Service level alerts

### Availability SLO burn

Alerts: `VetScribeAvailabilityBurnFast` (page), `VetScribeAvailabilityBurnMedium` (page),
`VetScribeAvailabilityBurnSlow` (ticket), `VetScribeLowTrafficErrors` (ticket).

More 5xx responses or failed streamed agent turns than the 99.99 % budget allows. Fast burns spend a month's budget in
about two days; slow burns in ten. 4xx responses are outside the SLI. At low traffic (under 100 requests an hour) the
burn alerts are held back and three errors in an hour open the low-traffic ticket instead.

**First three checks**
1. Readiness on every replica: `curl -s -o /dev/null -w '%{http_code}\n' https://<clinic>/readyz` (200 ready, 503 storage or catalog not ready). A 503 means storage: follow the PostgreSQL row of the ADR's per-dependency table.
2. Which routes fail: in Prometheus, `topk(5, sum by (route, status) (rate(vet_http_requests_total{job="vetscribe",status=~"5.."}[5m])))` and `sum by (source, outcome) (rate(vet_agent_turns_total{job="vetscribe"}[5m]))`. Failed agent turns point to [Model providers unavailable](#model-providers-unavailable).
3. Recent change: the last deploy time (`docker compose -f docker-compose.deploy.yml ps`), then the app log (`docker compose -f docker-compose.deploy.yml logs --since 30m app`). If the burn started with a deploy, roll back ([production runbook, Roll back](production-runbook.md#roll-back)).

### Read latency SLO burn

Alerts: `VetScribeReadLatencyBurnFast` (page), `VetScribeReadLatencyBurnMedium` (page), `VetScribeReadLatencyBurnSlow` (ticket).

More than 5 % of reads (`GET`, `HEAD`) took longer than 300 ms at the burn rate shown. Model-time routes (chat,
upload, Ask Rx, agent runs) are excluded.

**First three checks**
1. Slowest routes: `topk(5, histogram_quantile(0.95, sum by (route, le) (rate(vet_http_request_duration_seconds_bucket{job="vetscribe",method="GET"}[5m]))))`.
2. Database pressure: PostgreSQL `pg_stat_activity` for long or waiting queries and the provider's CPU/IO graphs (on SQLite, host disk IO). `vet_db_pool_connections{state="waiting"}` helps when present; it is not reported on every deployment (#236).
3. Host capacity: `docker stats --no-stream` on each replica for CPU and memory (ADR: about 50 % CPU headroom at peak).

### Mutation latency SLO burn

Alerts: `VetScribeMutationLatencyBurnFast`, `VetScribeMutationLatencyBurnMedium` (page), `VetScribeMutationLatencyBurnSlow` (ticket) for
saves and approvals p95 < 500 ms; `VetScribeMutationLatencyP99BurnFast`, `VetScribeMutationLatencyP99BurnMedium` (page),
`VetScribeMutationLatencyP99BurnSlow` (ticket) for p99 < 1 s.

Writes (`POST`, `PUT`, `PATCH`, `DELETE`) are slower than their targets. Each write is one serializable transaction, so
contention shows here first.

**First three checks**
1. Slowest write routes: `topk(5, histogram_quantile(0.99, sum by (route, le) (rate(vet_http_request_duration_seconds_bucket{job="vetscribe",method=~"POST|PUT|PATCH|DELETE"}[5m]))))`.
2. Retries and locks: `rate(vet_db_transaction_retries_total[5m])` when reported, and PostgreSQL `pg_locks` joined to `pg_stat_activity` for blocked writers.
3. Background work competing with staff: snapshot and archive timing in the app log (`backup:`, `archive`) and whether a migration or import is running.

### No metrics from VetScribe

Alerts: `VetScribeMetricsAbsent` (page), `VetScribeReplicaScrapeFailing` (ticket).

Prometheus cannot scrape any replica (or one replica). Without data no burn alert can fire, so this is treated as an outage.

**First three checks**
1. Is the app running and ready: `curl -s https://<clinic>/livez` and `/readyz` from the Prometheus host.
2. Scrape errors: Prometheus **Status → Targets** for job `vetscribe` (401 or 403: the `metrics-read` token or `VET_API_CLIENTS` entry; 404: `VET_METRICS_ENABLED` is not `true`; a request-guard refusal: the scrape `Host` is not in `ALLOWED_ORIGINS`).
3. Test the scrape by hand: `curl -s -H 'Authorization: Bearer <metrics token>' https://<clinic>/api/metrics | head`.

### Synthetic readiness probe failing

Alert: `VetScribeSyntheticProbeFailing` (page).

Every ops probe has seen `/readyz` fail for a minute (the ADR's 30-second synthetic probe).

**First three checks**
1. Readiness body: `curl -s https://<clinic>/readyz` (it names the failing part: database, catalog, draining).
2. From the probe host: `node scripts/ops-probe.js --config <probe.json> --once | grep vet_probe_http` to rule out the probe's own network path.
3. Storage: follow the PostgreSQL row of the [ADR's per-dependency table](adr-ha-01-consistency-and-availability.md#per-dependency-behaviour); on SQLite, `npm run restore -- verify`.

### Model providers unavailable

Alerts: `VetScribeModelsUnavailable` (page), `VetScribeAgentTurnsFailing` (ticket).

No replica has a model provider it may call (every breaker open or no evaluated model), or more than 1 % of chat and
intake turns failed although their HTTP status was 200. Deterministic screens and approvals keep working.

**First three checks**
1. Provider state: `GET /api/agents/status` as an administrator (breaker state and reason per provider; `not_evaluated` means a model has no passing live report).
2. The app log: `agent providers: all providers down (agent=<id> reason=<code>)` and `agent provider failover:` lines (reason codes only).
3. The providers' own status pages and keys: `OPENROUTER_API_KEY` / `OPENAI_API_KEY` in the VM's `.env` ([production runbook, AI model providers](production-runbook.md#ai-model-providers-and-failover-ha-10-214)). Breakers retry by themselves after 15 s, doubling to 5 minutes.

## Clinic operations alerts

### Approvals overdue

Alerts: `VetScribeApprovalsOverdue` (ticket, older than 30 minutes), `VetScribeApprovalsOverdueCritical` (page, older than 4 hours).

A proposal has waited longer than the threshold for a staff decision. With the default `APPROVAL_TIMEOUT_MS` (5
minutes) a proposal this old means expiry is not running or the timeout was raised.

**First three checks**
1. Queue figures: `vetscribe:approval_queue_depth:max` and `vetscribe:approval_queue_oldest_age_seconds:max` in Prometheus.
2. The configured `APPROVAL_TIMEOUT_MS` on each replica (up to 24 hours is allowed). If it is above 30 minutes, raise this alert's threshold to match.
3. The app log for approval expiry errors and the audit history for recent `approval` events (`GET /api/audit/history` with the `audit-read` scope); restart recovery logs pending approvals it found.

### Draft jobs failed

Alerts: `VetScribeDraftJobsFailed` (ticket, the failed count rose in the last hour), `VetScribeDraftJobsFailedMany` (ticket, ten or more).

Agent draft jobs ended in `failed`. Model outages keep jobs queued (HA-09), so a failure is usually a job-specific error.

**First three checks**
1. Job states: `vet_agent_jobs{job="vetscribe"}` by `state`, and whether `deferred` is also growing (a provider outage).
2. The failed runs for an affected visit: `GET /api/visits/<visit>/agent-runs` (reason codes, no clinical text).
3. The agent switch and model: `GET /api/agents` and [autonomous agents](autonomous-agents.md); a switched-off agent or an unevaluated first model fails every job.

### Archive backlog

Alerts: `VetScribeArchiveBacklog` (ticket, oldest unarchived event older than 26 hours), `VetScribeArchiveBacklogCritical` (page, older than 48 hours).

The daily archive batch has not acknowledged committed audit events. Nothing is lost from the clinic database.

**First three checks**
1. `node scripts/archive.js health --config <archive.config.json>` (`lagging`, `reconcile_required`, `quarantined`, `source_unavailable`; exit 4 is backlog).
2. The archiver schedule's last run and exit code, and the alert outbox (`archive_backlog`, `archive_append_failed`).
3. Follow [archive runbook, Incident procedures](archive-runbook.md#incident-procedures) for the state `health` printed.

### Catalog aging

Alerts: `VetScribeCatalogAging` (ticket, older than 180 days), `VetScribeCatalogExpired` (page, older than 365 days: prescribing recommendations are blocked).

**First three checks**
1. The active catalog: `GET /health` (`catalog.version`, `asOf`, `ageDays`).
2. The scheduled refresh workflow's last run and its PR ([catalog refresh, Failure handling](catalog-refresh.md#failure-handling)).
3. Whether the deployed image carries the merged catalog: compare `catalog-manifest.json` on `main` with the running version, then deploy.

### Snapshot stale

Alerts: `VetScribeSnapshotStale` (ticket, none in 26 hours), `VetScribeSnapshotStaleCritical` (page, none in 72 hours).

Snapshots are taken hourly when something changed, so a quiet night is normal and a missing day is not.

**First three checks**
1. `npm run restore -- list-snapshots` for the newest snapshot time.
2. The app log for `backup:` errors and the configured `BACKUP_INTERVAL_MS`.
3. Whether the scheduled-work leader is running (HA-03): exactly one replica should log scheduled snapshots.

### Metrics source down

Alert: `VetScribeMetricsSourceDown` (ticket).

A durable source (`approvals`, `jobs`, `snapshots`, `archive`, `catalog`, `models`, `clinic_binding`, `database`) has
reported `vet_metrics_source_up 0` on every replica for 10 minutes. Its gauges are missing, so the alerts above that use
it cannot fire. Short flaps are expected under overlapping scrapes (#237) and do not alert.

**First three checks**
1. Which source: the alert's `source` label; `clinic_binding` means the volume is not verified for `VET_CLINIC_ID`.
2. Storage health: `npm run restore -- verify` and `/readyz`.
3. The scrape timeout: `VET_METRICS_SOURCE_TIMEOUT_MS` (default 2000) against the database's query times; scrape no more often than every 15 s.

## Integrity and expiry alerts

### Audit chain verification

Alerts: `VetScribeAuditChainVerificationFailed` (page), `VetScribeAuditChainVerificationStale` (ticket),
`VetScribeAuditChainVerificationMissing` (ticket).

The ops probe's `audit_chain` check (normally `node scripts/archive.js verify`, which verifies signatures, batch hashes
and the hash chain) did not exit 0, has not run for two intervals, or is not configured.

**First three checks**
1. Run the configured command by hand with the operator identity: `node scripts/archive.js verify --config <archive.config.json>`; exit 3 is an integrity problem.
2. `npm run restore -- verify` for the clinic datastore and audit health on the source side.
3. On exit 3, do not delete or overwrite anything: preserve the report and follow [archive runbook, Incident procedures](archive-runbook.md#incident-procedures) (quarantine) and open a security incident. For stale or missing, check the probe's log and its `checks` config.

### Verification command failed

Alert: `VetScribeProbeCheckFailed` (ticket).

A configured check other than `audit_chain` (for example `datastore`, `npm run restore -- verify`) did not exit 0 for 15 minutes.

**First three checks**
1. The failing check's name (`check` label) and its `argv` in the probe config.
2. Run that command by hand in the probe's environment and read its exit code and stderr.
3. If it is `datastore`: `/readyz` and the storage section of the [production runbook](production-runbook.md#postgresql-storage-optional-136).

### Ops probe absent

Alert: `VetScribeOpsProbeAbsent` (ticket).

Prometheus is not scraping `job="vetscribe-probe"`. Readiness, audit chain, certificate and credential alerts cannot fire.

**First three checks**
1. Is the probe running: `systemctl status vetscribe-ops-probe` (or its container) and its last log lines.
2. `curl -s http://<probe host>:9469/metrics | head` from the Prometheus host.
3. Prometheus **Status → Targets** for job `vetscribe-probe`, and the probe config (`node scripts/ops-probe.js --config <probe.json> --once` refuses an invalid config with a fixed message).

### TLS certificate expiry

Alerts: `VetScribeTlsCertificateExpiring` (ticket, under 14 days), `VetScribeTlsCertificateExpiringCritical` (page, under 3 days),
`VetScribeTlsCertificateExpired` (page), `VetScribeTlsCertificateProbeFailed` (ticket, unreadable).

**First three checks**
1. Which certificate: the `certificate` label, then its `file` or `host` in the probe config.
2. The certificate itself: `openssl x509 -in <file> -noout -enddate`, or `openssl s_client -connect <host>:443 -servername <host> </dev/null | openssl x509 -noout -enddate`.
3. The renewal job (ACME client or the proxy's certificate manager, `docker-compose.proxy.yml`): its last run and log. After renewal, reload the proxy; the probe reads the new expiry within `inventoryIntervalSeconds`.

### Credential expiry

Alerts: `VetScribeCredentialExpiring` (ticket, under 14 days), `VetScribeCredentialExpiringCritical` (page, under 3 days),
`VetScribeCredentialExpired` (page), `VetScribeProbeInventoryInvalid` (ticket).

For `VetScribeAppCredentialExpiring`, match the `kind` and `id` labels to the machine token slot or certificate
on the serving replicas. See the [credential rotation runbook](../security/credential-rotation.md#expiry-alerts).

The credential inventory says a credential (OIDC client secret, archive identity, model provider key, machine client
token) expires soon or has expired, or the inventory cannot be read.

**First three checks**
1. Which credential: the `credential` label, and its record in the authoritative system the inventory is exported from (secrets manager, IdP client, cloud IAM).
2. Rotate it following [production runbook, Secret rotation](production-runbook.md#secret-rotation) (and `VET_API_CLIENTS` for machine tokens), then update the inventory's `expiresAt`.
3. For an invalid inventory: validate the file shape (`inventoryFormat`, `credentials[].credential`, `credentials[].expiresAt` with a time zone, nothing else) and the export job that writes it.
