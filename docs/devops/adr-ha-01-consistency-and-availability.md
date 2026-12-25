# ADR HA-01: Consistency model, availability targets, RPO and RTO

**Story:** HA-01 ([#177](https://github.com/jbaker7989/VetManagementService/issues/177)) · **Feature:** HA-001 ([#170](https://github.com/jbaker7989/VetManagementService/issues/170)) · **Date:** 2026-12-25

## Status

Accepted. The consistency decision follows the 2026-12-25 gap review, and the availability target was set by the product owner on 2026-12-25. The database and archive targets follow from that availability target. The pull request for #177 asks the product owner to confirm them. Later HA stories build toward this ADR; changing a target means a new ADR that supersedes this one.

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
| Model provider down | Chat, intake and Ask Rx cannot reach the model. | Chat, intake and Ask Rx are shown as unavailable, with a message to use the standard screens. | Deterministic screens keep working: records, visits, approvals, billing previews and the formulary checks done in code. | Draft jobs stay queued and retry with backoff (HA-09, [#185](https://github.com/jbaker7989/VetManagementService/issues/185)); chat works again when the provider answers. |
| Archive storage down (Object Lock bucket) | Archive batches cannot be uploaded. | Nothing in the clinic screens; operators get an alert. | All clinical work. Batches queue in the database and an alert is raised. Retention deletes nothing. | The next scheduled run uploads the queued batches in order and reconciles them ([archive runbook](archive-runbook.md#incident-procedures)). |
| Mail or delivery service down | Owner messages and reminders cannot be sent. | The message shows as waiting to send, never as sent. | Everything else. Messages stay in the outbox (`lib/deliveryOutbox.js`); an attempt with no recorded outcome counts as not delivered. | The outbox retries; a later attempt records the outcome once. |
| FDA source down (catalog refresh) | The scheduled catalog refresh cannot download a new version. | Nothing until the catalog ages; then the usual catalog-age warning on prescribing screens. | The active catalog version stays in use, and catalog-age warnings apply as it ages ([catalog refresh](catalog-refresh.md#failure-handling)). | The next scheduled refresh installs a new version through the normal gates. |

### Targets

The availability target was set by the product owner on 2026-12-25. The database and archive targets follow from it.

- **Clinic service availability:** 99.99% monthly, about 4 minutes 23 seconds of downtime a month. Maintenance is not excluded, so deploys and migrations must cause no downtime (HA-05, HA-06). Availability is measured as the share of minutes in which clinical requests succeed (OBS-03, [#188](https://github.com/jbaker7989/VetManagementService/issues/188)).
- **Error budget policy:** the error budget is the 0.01% of the month the service may be unavailable. When the monthly budget is spent, feature releases pause for reliability work until the cause is fixed. Releases that only fix reliability or security continue.

| Scope | RPO | RTO | How |
|---|---|---|---|
| Clinic database | 5 minutes through continuous WAL archiving (DB-12, [#145](https://github.com/jbaker7989/VetManagementService/issues/145)); near zero for committed writes once a synchronous standby is in place (HA-07) | 5 minutes or less | Automatic primary failover to a standby (HA-07, [#183](https://github.com/jbaker7989/VetManagementService/issues/183)). A 1-hour recovery would use 14 months of error budget, so a manual restore is the disaster path only, not the availability path. |
| Archive | 24 hours (daily batch) | 4 hours | The archive is not in the request path. Batches not yet uploaded stay in the clinic database, so an archive outage loses nothing retained. |

### Today's deployment

Today's single-replica deployment does not meet the 99.99% target. Every deploy restarts the only container (a few seconds of downtime), a lost replica or host is an outage until it is replaced, and a PostgreSQL failover needs an app restart. These stories close the gap: HA-02 (one clock), HA-03 (background work once), HA-04 (sessions survive a replica), HA-05 (multiple replicas and rolling deploys), HA-06 (compatible migrations) and HA-07 (failover handling). HA-08 proves the outage contract and HA-09 keeps agent work through model outages. Until HA-02 to HA-05 land, run one app replica, on PostgreSQL as well.

### Story mapping

| Story | Property it delivers |
|---|---|
| HA-02 ([#178](https://github.com/jbaker7989/VetManagementService/issues/178)) | One clock: leases, expiries, job claims and approval expiry are decided on database time, so clock skew between replicas cannot create two lease holders or expire a session early. |
| HA-03 ([#179](https://github.com/jbaker7989/VetManagementService/issues/179)) | Scheduled snapshots and sweeps run once across all replicas, not once per replica. |
| HA-04 ([#180](https://github.com/jbaker7989/VetManagementService/issues/180)) | Chat and intake sessions and the one-turn lock live in the database, so losing a replica loses no session and no turn runs twice. |
| HA-05 ([#181](https://github.com/jbaker7989/VetManagementService/issues/181)) | Several replicas behind a load balancer, with rolling deploys that cause no downtime. |
| HA-06 ([#182](https://github.com/jbaker7989/VetManagementService/issues/182)) | Migrations stay compatible with the previous release, so old and new replicas can run during a rolling deploy. |
| HA-07 ([#183](https://github.com/jbaker7989/VetManagementService/issues/183)) | A primary failover is a short write pause that recovers by itself within the 5-minute RTO, proven by a drill. |
| HA-08 ([#184](https://github.com/jbaker7989/VetManagementService/issues/184)) | The per-dependency outage contract above, implemented and proven by fault-injection tests. |
| HA-09 ([#185](https://github.com/jbaker7989/VetManagementService/issues/185)) | Draft jobs survive a model-provider outage longer than the current 1- and 5-minute backoff. |

## Consequences

- **Writes stop during a database outage or failover.** That is the intended trade: staff wait a few minutes or use paper, and no record diverges. The 5-minute RTO keeps that pause inside the monthly budget only if failovers are rare, so HA-07's drill and OBS-03's alerts matter.
- **Zero-downtime deploys are a requirement, not an option.** With maintenance not excluded, a restart-style deploy alone spends the budget. HA-05 and HA-06 come before any second replica.
- **A managed PostgreSQL with automatic failover is needed** to meet the 5-minute RTO; a single self-run database cannot.
- **No offline mode.** The app never accepts clinical writes it cannot commit. A future offline mode would need a new ADR with its own conflict rules.
- **Dependencies other than PostgreSQL degrade, not fail.** Sign-in, model, archive, mail and FDA outages each keep the core clinical screens working, as listed above.
- **SQLite stays single-host.** Two app containers must never share one SQLite volume; SQLite cannot meet these targets and is deprecated for production.

## Alternatives considered

- **Availability first (AP): accept writes on both sides of a partition and merge later.** Rejected. Merging clinical records, doses and controlled-substance counts after the fact needs human review of every conflict, and a wrong merge is a patient-safety and legal risk.
- **Multi-primary PostgreSQL or a distributed SQL database.** Rejected for now. It adds conflict handling or new failure modes the team does not need for one clinic per database. One primary with automatic failover meets the targets.
- **Queue clinical writes in the app while the database is down.** Rejected. A queued write could be applied minutes later over a newer change, and staff would believe it was saved. Fail closed is simpler and honest.
- **Keep SQLite and scale by host size.** Rejected. One host cannot survive its own loss or deploy without downtime, so it cannot meet 99.99%.
- **A lower availability target (99.9%) with announced maintenance excluded.** This was the first proposal. The product owner set 99.99% with no exclusion on 2026-12-25 instead.
