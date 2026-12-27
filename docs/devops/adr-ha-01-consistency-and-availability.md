# ADR HA-01: Consistency model, availability targets, RPO and RTO

**Story:** HA-01 ([#177](https://github.com/jbaker7989/VetManagementService/issues/177)) · **Feature:** HA-001 ([#170](https://github.com/jbaker7989/VetManagementService/issues/170)) · **Date:** 2026-12-25

## Status

Accepted for HA-01 ([#177](https://github.com/jbaker7989/VetManagementService/issues/177)). The consistency decision follows the 2026-12-25 gap review. Every target below was decided by the product owner on 2026-12-25. Later HA stories build toward this ADR; changing a target means a new ADR that supersedes this one.

## Context

VetScribe keeps clinical records, prescriptions, controlled-substance entries and approvals. A lost or duplicated write can mean a wrong dose on a record, a controlled-substance count that does not reconcile, or two vets approving conflicting changes. Staff can work from paper for a few minutes. They cannot safely work from two diverging copies of a record.

Today VetScribe runs as one app container. Storage is either SQLite on one volume (deprecated for production, see [`deprecations.md`](../product/02-planning-and-alignment/deprecations.md)) or one PostgreSQL database ([storage authority](storage-authority.md#postgresql-db-001-136)). On PostgreSQL every write already runs in one `SERIALIZABLE` transaction (`lib/storage/postgresAuthority.js`).

The [2026-12-25 gap review](../product/02-planning-and-alignment/gap-analysis-2026-12-25.md#1-high-availability-consistency-and-partition-tolerance-new-feature-ha-001-170) found that there was no written consistency model or availability target. The [production runbook](production-runbook.md#constraints) said only "Single replica". Each later HA story (HA-02 to HA-09) needs one shared target to build toward. Without one, "high availability" could be read as "keep accepting writes when the database is unreachable", which is unsafe for clinical data.

## Decision

### Consistency model (CAP choice)

VetScribe prefers consistency to availability for clinical writes. It uses one PostgreSQL primary and serializable transactions, and fails closed. During a partition, writes stop and staff see a clear message. Data is never accepted on both sides of a split. "Partition tolerant" here means the system behaves correctly and recovers by itself during and after a partition. It does not mean it keeps accepting writes.

This means:
- **One writer.** Clinical state has exactly one authority: the PostgreSQL primary. App replicas are stateless; they hold no clinical state that another replica needs (HA-03, HA-04).
- **Serializable writes.** Each clinical change is one `SERIALIZABLE` transaction. A serialization failure is retried within the existing budget, or reported. It is never committed partly.
- **Fail closed.** If the app cannot reach a writable primary, a clinical write is refused. Nothing is queued in app memory or on local disk to be written later, so no stale write can surface after recovery.
- **One clock.** Leases, expiries and job claims are decided on the database clock, not each replica's clock (HA-02).
- **Automatic recovery.** When the primary returns or a standby is promoted, the app reconnects and readiness recovers without a restart (HA-07).

### Per-dependency behaviour

This is the target behaviour. HA-08 ([#184](https://github.com/jbaker7989/VetManagementService/issues/184)) implements the outage contract and proves each row with a fault-injection test. Where today's messages differ (for example the current 503 text is "Clinic storage unavailable"), HA-08 brings them in line.

| Dependency | What fails | What staff see | What keeps working | How it recovers |
|---|---|---|---|---|
| PostgreSQL unreachable or failing over | Every clinical read and write returns 503. Nothing is cached for writing later. Readiness fails, so the load balancer stops routing to the replica. | "Records unavailable, nothing was saved." A change in progress must be entered again once records return. | Static pages and sign-in pages load; no clinical data is shown or saved. | The pool discards broken connections and reconnects with backoff; readiness recovers by itself when a writable primary is reachable, within the database RTO (HA-07, [#183](https://github.com/jbaker7989/VetManagementService/issues/183)). |
| OIDC provider down (staff sign-in) | New staff sign-ins and token refreshes fail. | A clear message that sign-in is unavailable and to try again shortly; staff already signed in are not interrupted. | Existing sessions continue until they expire, because sessions are stored in the clinic database. | Sign-in works again as soon as the provider answers; no operator action. |
| Model provider down | Chat, intake, Ask Rx and draft jobs cannot reach one model provider or region. Traffic fails over to the second provider or region; only a model that has passed its live evaluation serves. | Nothing while a failover provider serves. If all are down: chat, intake and Ask Rx are shown as unavailable, with a message to use the standard screens. | Deterministic screens and approvals keep working: records, visits, approvals, billing previews and the formulary checks done in code. | Failover is automatic (HA-10, [#214](https://github.com/jbaker7989/VetManagementService/issues/214)). If all are down, draft jobs stay queued and retry with backoff (HA-09, [#185](https://github.com/jbaker7989/VetManagementService/issues/185)), and chat works again when a provider answers; that time counts against the error budget. |
| Archive storage down (Object Lock bucket) | Archive batches cannot be uploaded. | Nothing in the clinic screens; operators get an alert. | All clinical work. Batches queue in the database and an alert is raised. Retention deletes nothing. | The next scheduled run uploads the queued batches in order and reconciles them ([archive runbook](archive-runbook.md#incident-procedures)). |
| Mail or delivery service down | Owner messages and reminders cannot be sent. | The message shows as waiting to send, never as sent. | Everything else. Messages stay in the outbox (`lib/deliveryOutbox.js`); an attempt with no recorded outcome counts as not delivered. | The outbox retries; a later attempt records the outcome once. |
| FDA source down (catalog refresh) | The scheduled catalog refresh cannot download a new version. | Nothing until the catalog ages; then the usual catalog-age warning on prescribing screens. | The active catalog version stays in use, and catalog-age warnings apply as it ages ([catalog refresh](catalog-refresh.md#failure-handling)). | The next scheduled refresh installs a new version through the normal gates. |

### Targets

All targets were decided by the product owner on 2026-12-25.

- **Scope:** the whole service, AI features included, 24×7, measured monthly. Availability is measured as successful requests, plus a 30-second synthetic probe (OBS-03, [#188](https://github.com/jbaker7989/VetManagementService/issues/188)). A whole-region loss is excluded from the SLO and covered by disaster recovery (below).
- **Availability:** 99.99% monthly, about 4 minutes 23 seconds of downtime a month (52.6 minutes a year). Maintenance is not excluded, so deploys and migrations must cause no downtime (HA-05, HA-06).
- **Restore and detect times:**
  - MTTR ≤ 5 minutes, and ≤ 2 minutes for automated failover.
  - MTTD ≤ 1 minute.
  - MTTA (on-call acknowledges the alert) ≤ 5 minutes.
  - MTBF between user-facing incidents ≥ 35 days.

| Scope | RPO | RTO | How |
|---|---|---|---|
| Clinic database | ≤ 5 minutes for committed writes: replication lag is alerted and bounded, with continuous WAL archiving (DB-12, [#145](https://github.com/jbaker7989/VetManagementService/issues/145)) | ≤ 2 minutes | Automatic failover to an asynchronous standby in another zone (HA-07, [#183](https://github.com/jbaker7989/VetManagementService/issues/183)). Point-in-time recovery covers 35 days, with a restore drill every quarter. |
| App servers | None (stateless) | 0 | At least 3 replicas across 3 zones; losing one costs no downtime (HA-03 to HA-05). |
| Region disaster (outside the SLO) | ≤ 5 minutes | ≤ 1 hour | Recover into a second region from the WAL archive. |
| Archive | 24 hours (daily batch) | 4 hours | The archive is not in the request path. Batches not yet uploaded stay in the clinic database, so an archive outage loses nothing retained. |

- **AI features at 99.99%:** at least two model providers or regions, with automatic failover. Each Ask Rx and clinical model must pass its live evaluation before it can serve. If every provider is down, deterministic screens and approvals keep working, and that time counts against the budget. This is new scope: HA-10 (#214), below.
- **Latency:** reads p95 < 300 ms. Saves and approvals p95 < 500 ms, p99 < 1 s.
- **Deploys:** rollback ≤ 2 minutes; change failure rate under 5%.
- **Capacity:** N+1 at peak, with about 50% CPU headroom.
- **Error budget policy:** the error budget is the 0.01% of the month the service may be unavailable. When the monthly budget is spent, feature releases pause for reliability work until the cause is fixed. Releases that only fix reliability or security continue.

### Today's deployment

Today's single-replica deployment does not meet these targets. Every deploy restarts the only container (a few seconds of downtime), a lost replica or host is an outage until it is replaced, a PostgreSQL failover needs an app restart, there are no metrics or alerts to detect an incident within a minute, and the AI features depend on one model provider. These close the gap:
- HA-02 (one clock), HA-03 (background work once), HA-04 (sessions survive a replica), HA-05 (multiple replicas across zones and rolling deploys), HA-06 (compatible migrations), HA-07 (failover to a standby) and HA-08 (the outage contract, fault-tested).
- OBS-01, OBS-02, OBS-03 and OBS-04 ([#186](https://github.com/jbaker7989/VetManagementService/issues/186)–[#189](https://github.com/jbaker7989/VetManagementService/issues/189)): metrics, tracing, SLOs and alert rules for MTTD and MTTA, and central logs.
- DB-12 ([#145](https://github.com/jbaker7989/VetManagementService/issues/145)): WAL archiving, point-in-time recovery and restore drills.
- The AI-failover gap: HA-10 ([#214](https://github.com/jbaker7989/VetManagementService/issues/214)), below.

HA-09 keeps agent work through model outages. Until HA-02 to HA-05 land, run one app replica, on PostgreSQL as well.

### Story HA-10: AI model provider failover with live-eval gating

New scope from the 2026-12-25 targets, filed as HA-10 ([#214](https://github.com/jbaker7989/VetManagementService/issues/214)), **AI features at 99.99% through model provider failover**, under HA-001 ([#170](https://github.com/jbaker7989/VetManagementService/issues/170)). The acceptance criteria below are the ones this ADR set out; the issue is authoritative.

As a clinic, I want chat, intake, Ask Rx and draft agents to keep working when one model provider or region fails, so that the AI features meet the same 99.99% target as the rest of the service.

- [ ] At least two model providers or regions are configured for each AI feature; a request that fails on one with a timeout, 5xx or rate limit automatically fails over to the next within the request's time budget.
- [ ] Each Ask Rx and clinical model must pass its live evaluation (the capture, safety and Rx suites at their thresholds) before it can serve; a model that has not passed is never selected, even as a failover.
- [ ] Provider health is tracked per provider; an unhealthy provider is skipped and retried with backoff, and recovers by itself.
- [ ] If every provider is down, chat, intake and Ask Rx show a clear unavailable message; deterministic screens and approvals keep working; draft jobs stay queued (HA-09); the time is counted against the error budget.
- [ ] A failover is visible in metrics and logs (provider, reason code, no patient data) and alerts when all providers are down.
- [ ] Unit, integration and end-to-end tests inject a provider outage and prove failover, eval gating and the all-down behaviour.

### Story mapping

| Story | Property it delivers |
|---|---|
| HA-02 ([#178](https://github.com/jbaker7989/VetManagementService/issues/178)) | One clock: leases, expiries, job claims and approval expiry are decided on database time, so clock skew between replicas cannot create two lease holders or expire a session early. |
| HA-03 ([#179](https://github.com/jbaker7989/VetManagementService/issues/179)) | Scheduled snapshots and sweeps run once across all replicas, not once per replica. |
| HA-04 ([#180](https://github.com/jbaker7989/VetManagementService/issues/180)) | Chat and intake sessions and the one-turn lock live in the database, so losing a replica loses no session and no turn runs twice. Implemented as the turn lease, the typed handover and proxy affinity ([chat-transcripts.md](chat-transcripts.md)). |
| HA-05 ([#181](https://github.com/jbaker7989/VetManagementService/issues/181)) | Several replicas behind a load balancer, with rolling deploys that cause no downtime. |
| HA-06 ([#182](https://github.com/jbaker7989/VetManagementService/issues/182)) | Migrations stay compatible with the previous release, so old and new replicas can run during a rolling deploy. |
| HA-07 ([#183](https://github.com/jbaker7989/VetManagementService/issues/183)) | A primary failover is a short write pause that recovers by itself within the 2-minute RTO, through an asynchronous standby in another zone, proven by a drill. |
| HA-08 ([#184](https://github.com/jbaker7989/VetManagementService/issues/184)) | The per-dependency outage contract above, implemented and proven by fault-injection tests. |
| HA-09 ([#185](https://github.com/jbaker7989/VetManagementService/issues/185)) | Draft jobs survive a model-provider outage longer than the current 1- and 5-minute backoff. |
| HA-10 ([#214](https://github.com/jbaker7989/VetManagementService/issues/214)) | AI features meet 99.99% through automatic failover across at least two model providers or regions, and only models that pass their live evaluation serve. **Delivered in round 11** (`lib/agents/providerPool.js`; runbook "AI model providers and failover"); live reports for each configured model are an owner step. |

## Consequences

- **Writes stop during a database outage or failover.** That is the intended trade: staff wait a few minutes or use paper, and no record diverges. The 2-minute RTO keeps that pause inside the monthly budget only if failovers are rare, so HA-07's drill and OBS-03's alerts matter.
- **Zero-downtime deploys are a requirement, not an option.** With maintenance not excluded, a restart-style deploy alone spends the budget. HA-05 and HA-06 come before any second replica.
- **A managed PostgreSQL with automatic failover is needed** to meet the 2-minute RTO, plus a WAL archive in a second region for disaster recovery; a single self-run database cannot.
- **No offline mode.** The app never accepts clinical writes it cannot commit. A future offline mode would need a new ADR with its own conflict rules.
- **An asynchronous standby can lose the last few seconds of committed writes on failover.** The RPO allows up to 5 minutes and replication lag is alerted; a synchronous standby was not chosen because it adds write latency against the 500 ms save target.
- **AI features need a second provider and live-eval gating** before they can count toward 99.99%; until HA-10 (#214) is delivered they are the largest single gap.
- **Dependencies other than PostgreSQL degrade, not fail.** Sign-in, model, archive, mail and FDA outages each keep the core clinical screens working, as listed above.
- **SQLite stays single-host.** Two app containers must never share one SQLite volume; SQLite cannot meet these targets and is deprecated for production.

## Alternatives considered

- **Availability first (AP): accept writes on both sides of a partition and merge later.** Rejected. Merging clinical records, doses and controlled-substance counts after the fact needs human review of every conflict, and a wrong merge is a patient-safety and legal risk.
- **Multi-primary PostgreSQL or a distributed SQL database.** Rejected for now. It adds conflict handling or new failure modes the team does not need for one clinic per database. One primary with automatic failover meets the targets.
- **Queue clinical writes in the app while the database is down.** Rejected. A queued write could be applied minutes later over a newer change, and staff would believe it was saved. Fail closed is simpler and honest.
- **Exclude AI features from the SLO.** Rejected by the product owner: staff rely on them, so they are in scope, with multi-provider failover.
- **Keep SQLite and scale by host size.** Rejected. One host cannot survive its own loss or deploy without downtime, so it cannot meet 99.99%.
- **A lower availability target (99.9%) with announced maintenance excluded.** This was the first proposal. The product owner decided 99.99% for the whole service, AI included, with no exclusion on 2026-12-25 instead.
