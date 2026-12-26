# Spec: HA-01 consistency and availability ADR (#177)

**Feature:** #170 HA-001 · **Type:** documentation story, P0, 2 points · **Depends on:** none ·
**Plan:** `plan-dev-round-10.md` § "#177 HA-01" (branch `r10/plan`, targets as of commit e1f23dd)

## User story
As the product owner, I want a written consistency and availability decision, so that every later HA story builds
toward the same target.

## Acceptance criteria
- **AC1 ADR and CAP choice.** `docs/devops/adr-ha-01-consistency-and-availability.md` exists with Status, Context,
  Decision, Consequences and Alternatives considered. The decision records that clinical writes are consistent and fail
  closed under a partition: one PostgreSQL primary, serializable transactions, data never accepted on both sides of a
  split, and "partition tolerant" meaning correct behaviour and automatic recovery, in the gap analysis wording.
- **AC2 Per-dependency behaviour.** One table, columns: dependency, what fails, what staff see, what keeps working, how
  it recovers. Exactly one complete row each for PostgreSQL (503, "records unavailable, nothing was saved", nothing
  cached for later, readiness fails), the OIDC provider (existing sessions continue until they expire; new sign-ins
  fail clearly), the model provider (chat, intake and Ask Rx unavailable; deterministic screens work; draft jobs retry,
  HA-09), archive storage (batches queue in the database, alert, retention deletes nothing), mail or delivery
  (messages stay in the outbox) and the FDA source (active catalog version stays; catalog-age warnings).
- **AC3 Targets.** Every target is marked as decided by the product owner on 2026-12-25 (plan commit 8c4abe6):
  - scope: the whole service, AI features included, 24×7, measured monthly as successful requests plus a 30-second
    synthetic probe; a whole-region loss is excluded and covered by disaster recovery;
  - availability 99.99% monthly (4 min 23 s a month, 52.6 min a year), maintenance not excluded (HA-05, HA-06);
  - MTTR ≤ 5 min (≤ 2 min automated failover), MTTD ≤ 1 min, MTTA ≤ 5 min, MTBF ≥ 35 days;
  - clinic database RTO ≤ 2 min (automatic failover to an asynchronous standby in another zone, HA-07), RPO ≤ 5 min
    with alerted, bounded replication lag and WAL archiving (#145), 35-day point-in-time recovery, quarterly drill;
  - app servers: at least 3 replicas across 3 zones, RTO 0; region disaster (outside the SLO): RTO ≤ 1 h, RPO ≤ 5 min;
  - archive RPO 24 h, RTO 4 h;
  - AI features at 99.99%: two providers or regions with automatic failover, live-eval gating, all-down time counted;
  - latency (reads p95 < 300 ms; saves and approvals p95 < 500 ms, p99 < 1 s), deploys (rollback ≤ 2 min, change
    failure rate < 5%), capacity (N+1 at peak, about 50% CPU headroom), and the error budget policy.
- **AC3a Gap and proposed story.** The ADR states that today's single-replica deployment does not meet the targets and
  names HA-02 to HA-08, OBS-01 to OBS-04, #145 and the AI-failover gap; it describes that story (title, user story and
  acceptance criteria), filed on 2026-12-26 as HA-10 (#214) under #170, with a HA-10 row in the story mapping. The "Model provider down" row fails over to a second provider or region first.
- **AC4 Story mapping.** For each of HA-02 to HA-10 (#178–#185, #214), the property it delivers, with its issue link.
- **AC5 Runbook.** The production runbook's "Single replica" constraint is replaced by a short pointer to the ADR and
  HA-02 to HA-07; the factual warning that two app containers must not share one SQLite volume stays.
- **AC6 Gap analysis.** The HA-01 row is marked done with a link to the ADR; the backlog-hygiene list matches the
  2026-12-25 check (#138, #142, #131 closed; #57–#63, #68, #69 open, with what is left in their comments).
- **AC7 Links resolve.** Every relative Markdown link in the ADR resolves, including heading anchors, starting from the
  runbook's link to it.

## Out of scope
- Implementing any behaviour in the table (HA-08 #184 implements and fault-tests it), metrics or SLO alerts (OBS-03).
- Any GitHub issue change (the coordinator ticks and closes).

## Clarify (recorded decisions)
1. **Targets changed twice during the round.** The plan first proposed 99.9% with announced maintenance excluded and a
   1-hour database RTO; then 99.99% (plan e1f23dd); then the product owner answered the open questions (plan 8c4abe6:
   scope, MTTx, 2-minute database RTO with an asynchronous standby, zones, region DR, latency, deploys, capacity, AI at
   99.99%). The ADR and tests use 8c4abe6; 99.9% is listed under Alternatives considered.
2. **Status is Accepted**, with every target recorded as decided by the product owner on 2026-12-25.
3. **Table rows are the target contract.** Where current behaviour differs (the 503 body is "Clinic storage
   unavailable" today), the ADR says HA-08 brings it in line rather than claiming it is already true.
4. **The AI-failover story was proposed in the ADR**; the coordinator filed it as HA-10 (#214) on 2026-12-26, and the
   ADR now links it as filed. The gap analysis is unchanged (it predates #214).
