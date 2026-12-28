# SLOs and alert rules (OBS-03, #188)

Prometheus rules for the [HA-01](adr-ha-01-consistency-and-availability.md) objectives and the clinic's operational
signals, built on the [OBS-01 scrape](metrics.md). Each alert's `runbook_url` points to its section of the
[on-call runbook](on-call-runbook.md), which lists the first three checks.

| File | What it is |
| --- | --- |
| `deploy/prometheus/rules/vetscribe-slo.rules.yml` | SLI recording rules and burn-rate, no-data, probe and model alerts. **Generated** by `node scripts/generate-slo-rules.js`; edit the script. |
| `deploy/prometheus/rules/vetscribe-ops.rules.yml` | Clinic gauge, audit chain, certificate and credential rules. |
| `deploy/prometheus/tests/*.test.yml` | `promtool test rules` unit tests with synthetic series. |
| `deploy/prometheus/prometheus.example.yml` | Scrape jobs and rule files for one clinic. |
| `deploy/prometheus/ops-probe.example.json`, `credential-inventory.example.json` | Ops probe and inventory examples. |
| `scripts/ops-probe.js` (`lib/opsProbe.js`) | The external probe, job `vetscribe-probe`. |

## Install

1. Enable the app's metrics and give Prometheus a `metrics-read` credential ([metrics.md, Setup](metrics.md#setup)).
   Add the scrape authority (for example `clinic.example:443`) to `ALLOWED_ORIGINS`.
2. Install the ops probe on a host that can reach the clinic (below) and start it:
   `node scripts/ops-probe.js --config /etc/vetscribe/ops-probe.json --listen 0.0.0.0:9469`.
3. Copy both rule files to Prometheus (for example `/etc/prometheus/rules/`) and add the two jobs from
   `deploy/prometheus/prometheus.example.yml`. The job names must be exactly `vetscribe` and `vetscribe-probe`:
   the rules select on them. Keep Prometheus's own `instance` label; add `pod` if you run on Kubernetes (the rules drop
   both when they combine replicas).
4. Check and reload: `promtool check rules /etc/prometheus/rules/vetscribe-*.rules.yml`, then
   `curl -X POST http://<prometheus>/-/reload` (with `--web.enable-lifecycle`) or restart Prometheus.
5. Route `severity="page"` to the on-call pager and `severity="ticket"` to the team queue in Alertmanager. Alertmanager
   routing is the operator's; these rules only set the labels.

**Local verification** (no live infrastructure; Docker or `promtool` on `PATH`):

```sh
node --test test/obs03-slo-alerts-unit.test.js          # promtool rule tests, probe and metric unit tests
node --test test/obs03-slo-alerts-integration.test.js   # real Prometheus loads the rules, scrapes two replicas and the probe
node --test test/obs03-slo-alerts-e2e.test.js           # spawned app and probe: alerts fire and resolve
# or directly:
promtool test rules deploy/prometheus/tests/vetscribe-slo.test.yml deploy/prometheus/tests/vetscribe-ops.test.yml
node scripts/generate-slo-rules.js --check
```

The tests use `promtool` on `PATH`, otherwise the `prom/prometheus:v3.5.0` image (`VET_PROMETHEUS_IMAGE` overrides it).
Without either they skip and say why. The integration and end-to-end tests bind the app and probe to `127.0.0.1` only,
and the disposable Prometheus container reaches them as follows:

| Host | Container networking | Scrapes | Prometheus listens on | Published port |
| --- | --- | --- | --- | --- |
| Linux (Docker Engine) | `--network host` | `127.0.0.1:<port>` | `127.0.0.1:<allocated loopback port>` | none (no `-p`) |
| macOS / Windows (Docker Desktop) | default bridge | `host.docker.internal:<port>` | `:9090` in the container | `127.0.0.1::9090` |

On Linux the `host-gateway` alias points at the bridge IP, which cannot reach sockets bound to `127.0.0.1`, so host
networking is the default there. `VET_PROMETHEUS_NETWORK=host|bridge` overrides the choice (for example Docker
Desktop on Linux, or rootless Docker, whose host network is not the runner's); `VET_PROMETHEUS_HOST` overrides the
scrape host. No listener in either mode is reachable from outside the machine.

## Service level indicators

| SLI | Good / eligible | Target (HA-01) | Budget |
| --- | --- | --- | --- |
| Availability | Eligible: `vet_http_requests_total` with status not 4xx, except `/api/metrics`, `/livez`, `/health`, `/readyz`. Bad: 5xx, plus failed streamed agent turns (`vet_agent_turns_total{outcome=~"provider_unavailable\|agent_error"}`) | 99.99 % monthly | 0.01 % |
| Read latency | `GET`, `HEAD` faster than 0.3 s | p95 < 300 ms | 5 % slower |
| Mutation latency | `POST`, `PUT`, `PATCH`, `DELETE` faster than 0.5 s | p95 < 500 ms | 5 % slower |
| Mutation tail latency | the same, faster than 1 s | p99 < 1 s | 1 % slower |

- **4xx is outside the SLI.** A refused, invalid or missing-resource request is neither successful work nor an outage,
  so it is left out of both sides of the ratio. Counting it as success would hide real failures behind client errors.
- **Streamed AI turns.** `POST /api/chat` and `POST /api/upload` answer HTTP 200 and report a failed turn as an `error`
  event inside the stream. `vet_agent_turns_total{source,outcome}` counts each finished turn (`source` chat, intake or
  other; `outcome` success, provider_unavailable, tool_limit, agent_error or other). Provider-unavailable and agent
  errors count as bad; `tool_limit` is a guard stop and, like a 4xx, is left out. Ask Rx answers 502 or 503 itself and
  is counted through its status code. When no turn has run, the turn term is 0, not missing.
- **Latency scope.** The model-time routes `/api/chat`, `/api/upload`, `/api/visits/:id/rx-consultations` and
  `/api/visits/:id/agent-runs` are out of the latency SLIs: their time is the model's. The OBS-01 histogram has no
  status label, so latency covers every eligible response, 4xx and 5xx included. OBS-03 adds the `le="0.3"` bucket
  for the read target; `0.5` and `1` already existed. Prometheus 3 stores `le="1"` as `"1.0"`; the rules match both.
- **Recording rules** (`vetscribe:*:rate<window>` for 5m, 30m, 1h, 2h, 6h and 1d): `sli_requests`, `sli_errors` and
  `availability_error_ratio` (all replicas summed: these are per-process counters), `latency_slow_ratio{sli}`, and
  `sli_requests`/`latency_requests` increases over 1h, 6h and 1d for the low-traffic floor.

## Burn-rate alerts

| Alert suffix | Long and short window | Burn | Availability ratio | Latency (5 % / 1 %) | Severity | Floor (eligible requests in the long window) |
| --- | --- | --- | --- | --- | --- | --- |
| `BurnFast` | 1h and 5m | 14.4× | > 0.144 % | > 72 % / > 14.4 % | page | 100 |
| `BurnMedium` | 6h and 30m | 6× | > 0.06 % | > 30 % / > 6 % | page | 300 |
| `BurnSlow` | 1d and 2h | 3× | > 0.03 % | > 15 % / > 3 % | ticket | 1000 |

Both windows must exceed the threshold, so an alert resolves within the short window once errors stop.

**Low traffic.** Below the floor a burn rate is noise (one error in 50 requests is 2 %). The burn alerts stay quiet and
`VetScribeLowTrafficErrors` opens a ticket at three or more bad events in an hour. The synthetic probe keeps paging for
total outages at any traffic level.

**No data.** A missing ratio never fires a burn alert. `VetScribeMetricsAbsent` pages when no `vetscribe` target is up
for one minute (MTTD ≤ 1 minute), including when none is configured. `VetScribeOpsProbeAbsent` reports a missing probe.

## Operational thresholds

| Signal | Metric (source) | Warning (ticket) | Critical (page) |
| --- | --- | --- | --- |
| Overdue approvals | `vet_approval_queue_oldest_age_seconds` (app) | > 30 min for 5 min | > 4 h for 5 min |
| Failed draft jobs | `vet_agent_jobs{state="failed"}` (app) | the count rose within the last hour; ≥ 10 for 15 min | – |
| Archive backlog | `vet_archive_backlog_oldest_age_seconds` (app) | > 26 h for 5 min | > 48 h for 5 min |
| Catalog age | `vet_rx_catalog_age_days` (app) | > 180 d for 15 min | > 365 d for 15 min |
| Snapshot age | `vet_snapshot_age_seconds` (app) | > 26 h for 5 min | > 72 h for 5 min |
| Metrics source | `vet_metrics_source_up` (app) | 0 on every replica for 10 min | – |
| Model availability | `vet_model_available` (app, per process) | > 1 % of turns failed in 15 min (≥ 3) | 0 on every replica for 2 min |
| Readiness | `vet_probe_http_success` (probe) | – | 0 on every probe for 1 min |
| Audit chain | `vet_probe_check_success{check="audit_chain"}` (probe) | not run for 2 intervals (10 min); not configured (30 min) | a failed run, for 1 min |
| Other checks | `vet_probe_check_success{check!="audit_chain"}` (probe) | 0 for 15 min | – |
| TLS certificates | `vet_tls_certificate_expiry_timestamp_seconds` (probe) | < 14 d; unreadable for 30 min | < 3 d; expired |
| Credentials | `vet_credential_expiry_timestamp_seconds` (probe) | < 14 d; inventory invalid for 15 min | < 3 d; expired |
| App machine tokens and mounted certificates | `vet_credential_expiry_seconds` (app) | < 14 d for 5 min | – |

If you raise `APPROVAL_TIMEOUT_MS` above 30 minutes, raise the approval threshold to match. The catalog warning comes
10 days before staff see the 190-day warning (`RX_CATALOG_WARN_DAYS`); adjust both together.

**One clinic, several replicas.** The approval, job, archive, catalog and snapshot gauges are read from the shared
clinic authority, so every replica reports the same figure. The rules take `max without (instance, pod)`, never
`sum`: summing three replicas would report three times the queue and fire thresholds early. Process counters (HTTP
requests, agent turns, provider attempts) are per replica and are summed. Model availability is per process (each
replica has its own breakers), so `max` across replicas asks "can any replica serve". Probe gauges from several probe
replicas take `min` for expiry and integrity (the worst view wins) and `max` for readiness (all must fail).

**Missing is not zero.** A gauge with no sample does not satisfy a threshold. When a source fails, its gauges go
missing and `VetScribeMetricsSourceDown` covers it after 10 minutes, so a scrape or two with a source down (#237) does
not page. No rule depends on the PostgreSQL pool or retry counters, which are not reported on every deployment (#236).

## Ops probe

`scripts/ops-probe.js` runs on a host that can reach the clinic and the commands it verifies. It serves `/metrics` for
Prometheus (`--listen`, default `127.0.0.1:9469`) or, with `--once`, runs everything once and prints the exposition for a
node_exporter textfile collector (`node scripts/ops-probe.js --config probe.json --once > /var/lib/node_exporter/vetscribe.prom`;
the rules then need that job relabelled to `vetscribe-probe`). Expected scrape labels: `job="vetscribe-probe"` and
`instance`; all other labels come from the config names below.

```json
{
  "configFormat": 1,
  "http": [{ "target": "readyz", "url": "https://clinic.example/readyz" }],
  "checks": [
    { "check": "audit_chain", "argv": ["node", "/opt/vetscribe/scripts/archive.js", "verify", "--config", "/etc/vetscribe/archive.json"], "intervalSeconds": 86400 },
    { "check": "datastore", "argv": ["npm", "--prefix", "/opt/vetscribe", "run", "restore", "--", "verify"], "intervalSeconds": 3600 }
  ],
  "certificates": [{ "certificate": "public", "host": "clinic.example" }, { "certificate": "proxy", "file": "/etc/ssl/clinic/fullchain.pem" }],
  "credentialInventory": "/etc/vetscribe/credential-inventory.json"
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `http[].target`, `url`, `intervalSeconds`, `timeoutMs` | 30 s, 5000 ms | Synthetic readiness probe (HA-01's 30-second probe); 2xx is success. |
| `checks[].check`, `argv`, `cwd`, `intervalSeconds`, `timeoutMs` | 3600 s, 600 000 ms | An existing verification command; exit 0 is success, anything else or a timeout is failure. Use `audit_chain` for `scripts/archive.js verify` (it verifies signatures, batch hashes and the audit hash chain; run it daily as the archive runbook says) and `datastore` for `npm run restore -- verify`. Output is discarded. |
| `certificates[]` | port 443, 5000 ms | `file` (a PEM; only the public certificate is read) or `host`/`port`/`servername` (a TLS handshake that reads the presented certificate's expiry; it does not judge trust). |
| `credentialInventory`, `inventoryIntervalSeconds` | 300 s | The credential inventory file, reread every interval (with the certificates). |

Names (`target`, `check`, `certificate`, `credential`) must match `^[a-z0-9][a-z0-9_-]{0,31}$` and be unique. They are
the only label values. URLs, hosts, paths, argv, command output, error text and secret values never appear in the
exposition, and config errors print a fixed message that echoes no input.

**Environment.** Commands inherit the probe's environment. `scripts/archive.js verify` needs the archive **operator**
identity named in its config (never the writer). `npm run restore -- verify` needs the clinic's storage settings
(`VET_DATA_DIR` or `VET_STORAGE`/`DATABASE_URL`). Run the probe as its own service user with read-only access.

**Failure behaviour.** A command that fails, hangs past its timeout or cannot start reports 0. An unreadable
certificate reports `vet_tls_certificate_probe_success 0` and no expiry sample. An invalid or unreadable inventory
reports `vet_probe_inventory_success 0` and no credential samples (with no inventory configured, neither is reported).
Results stay at their last value between runs, and `vet_probe_check_last_run_timestamp_seconds` shows when a check last
finished, so a stuck probe is visible as stale.

### Credential inventory

The probe never reads a secret. Operators export each credential's **expiry time** from the system that issues it into
a small JSON file, on a schedule (for example a nightly job):

```json
{ "inventoryFormat": 1, "credentials": [
  { "credential": "oidc-client-secret", "expiresAt": "2027-06-30T00:00:00Z" },
  { "credential": "archive-operator", "expiresAt": "2027-03-01T00:00:00Z" },
  { "credential": "metrics-scrape", "expiresAt": "2027-12-31T00:00:00Z" }
] }
```

| Credential | Authoritative expiry |
| --- | --- |
| OIDC client secret (`VET_OIDC_CLIENT_SECRET`) | The IdP's client secret expiry (for example Entra ID app registration, Okta client credential). |
| Archive identities (`identities.*` in the archive config) | Cloud IAM access key or role-session policy; the rotation date your policy sets for static keys. |
| Model provider keys (`OPENROUTER_API_KEY`, `OPENAI_API_KEY`) | The provider console's key expiry, or your rotation date for keys without one. |
| Machine clients (`VET_API_CLIENTS`) | The configured Unix expiry (`exp`). The app also publishes it by configuration slot on the [credential expiry gauge](../security/credential-rotation.md#expiry-alerts). |
| Deploy SSH key and registry access | Your rotation policy ([production runbook, Secret rotation](production-runbook.md#secret-rotation)). |

Only `credential` and `expiresAt` (ISO 8601 with a time zone) are allowed. Any other key, such as `secret`, `value`
or `token`, makes the whole file invalid, so a secret pasted by mistake is refused rather than exported.
