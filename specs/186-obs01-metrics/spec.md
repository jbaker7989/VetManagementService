# #186 OBS-01: Metrics for the service, agents and background work

**Issue:** [#186](https://github.com/jbaker7989/VetManagementService/issues/186) · **Round:** 12 · **Points:** 5 · **Feature:** #171 OBS-001
**Round plan:** `docs/product/02-planning-and-alignment/plan-dev-round-12.md`, section "#186 Expose operational metrics". #186 owns the metrics wiring and the HTTP route; #179 owns the scheduled portion of `server.js`.

## Story
As an operator, I want metrics for every critical path, so that I can see health and trends without querying the database.

## Acceptance criteria

Issue criteria (verbatim):
- **I1** A metrics endpoint (OpenTelemetry or Prometheus format), not public, exposes: request rate, latency and errors by route; database pool and serialization retries; approval queue depth and oldest age; agent job counts by state; model latency, tokens and cost by agent; archive backlog; catalog age; snapshot age.
- **I2** No patient, owner or staff identifiers appear in metric labels (tested).

Round plan criteria (traceable identifiers used in tests and `converge.md`):
- **AC1** Use Prometheus exposition unless an existing recorder offers a better project fit. Add a fail-closed scrape endpoint guarded by existing admin/operations authentication or a dedicated scrape credential. Document setup and disabled/unavailable semantics. Count HTTP requests and status by registered route template, include latency, PostgreSQL pool state and serialization retries, and expose approval depth and oldest age, job states, provider attempts by agent with latency/tokens/measured cost, archive backlog, and catalog/snapshot age. Derive durable gauges from clinic authority state using bounded queries and timeouts. Document metrics that lack a value, for example when provider pricing or storage is unavailable. (Covers I1.)
- **AC2** Build all label values from controlled vocabularies. Unknown routes get a fixed bucket, and identities, raw paths, query strings, prompts, record values and exception text stay out of exposition. Verify negative cases using synthetic identifiers and malformed requests. (Covers I2.)

## Clarifications (recorded decisions)
- **C1 Format.** Prometheus text exposition 0.0.4, written by a small in-repo recorder (`lib/metrics.js`). The project has no metrics recorder and no OpenTelemetry dependency; a dependency-free writer keeps the audit gate and image unchanged.
- **C2 Route and auth.** `GET /api/metrics`, behind the existing `/api` request guard (host/origin checks and machine bearer authentication). Allowed: a staff `admin` (OIDC) or a machine client whose `VET_API_CLIENTS` entry has the new, explicit `metrics-read` scope (no other scope implies it). Everyone else gets 403 and a durable `metrics.read` denial; a bad bearer token gets the existing 401.
- **C3 Disabled.** Off unless `VET_METRICS_ENABLED=true` (any value other than `true`, `false` or empty refuses to start). Off, the route is not registered and answers as any unknown API route (404), so a disabled deployment does not reveal the feature.
- **C4 Successful scrapes are not audited.** The exposition carries no clinical records or identifiers; auditing every 15 s scrape would flood the audit chain. Denials are audited.
- **C5 Missing vs zero.** A counter or gauge with a value prints a sample, including a measured `0`. A value that could not be measured prints no sample for that series (the `# HELP`/`# TYPE` lines stay). Each durable or process source reports `vet_metrics_source_up{source}` 1 or 0; 0 means its gauges are missing, never zero.
- **C6 Durable gauges** are read at scrape time from the clinic authority: one read transaction per source (approvals, jobs, snapshots, archive), each with a timeout (`VET_METRICS_SOURCE_TIMEOUT_MS`, default 2000 ms). Approval and job figures come from one new aggregate per table (`tx.stateStats`: `count(*)`/`min()` with `GROUP BY` over the indexed live rows), never from listing rows into the process.
- **C7 Approval oldest age** uses a new `proposedAt` field on each stored proposal (host clock at proposal time). Rows proposed before this change have no `proposedAt`; they count toward depth but not oldest age.
- **C8 Provider attempts** are recorded by the provider pool (`lib/agents/providerPool.js`) per attempt: agent, provider, outcome reason (closed vocabulary), latency. Tokens and cost come from the provider's own usage report on the assistant message (as the budget meter uses). Cost is added only when the provider reports a finite cost; attempts with and without a measured cost are counted separately (`cost="measured|unavailable"`).
- **C9 PostgreSQL pool and retries** are counters kept by the PostgreSQL authority (`authority.metrics()`); SQLite has neither, so those series are missing there (source `database` up, no pool samples).
- **C10 Archive backlog** is reported only when the clinic is bound (`VET_CLINIC_ID`) and an archive checkpoint exists; otherwise the series is missing (no archiver has run).
- **C11 Catalog age** is the active FDA catalog's eCFR age in days (as `/health`); snapshot age is seconds since the newest snapshot. No snapshot yet: missing.

## Out of scope
- Alert rules and paging (OBS-03, #188). Dashboards. Per-replica scheduling changes (#179).
