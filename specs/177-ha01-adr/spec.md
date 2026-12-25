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
- **AC3 Targets.** Availability 99.99% monthly (about 4 minutes 23 seconds), set by the product owner on 2026-12-25,
  maintenance not excluded so deploys and migrations cause no downtime (HA-05, HA-06). Clinic database: RPO 5 minutes
  (WAL archiving, #145), near zero once a synchronous standby exists; RTO 5 minutes or less through automatic failover
  (HA-07), with the 14-months-of-budget reason. Archive: RPO 24 hours, RTO 4 hours. Error budget policy: feature
  releases pause when the monthly budget is spent. The ADR states that today's single-replica deployment does not meet
  the target and which HA stories close the gap.
- **AC4 Story mapping.** For each of HA-02 to HA-09 (#178–#185), the property it delivers, with its issue link.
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
1. **Targets changed during the round.** The plan first proposed 99.9% with announced maintenance excluded and a
   1-hour database RTO. The coordinator relayed the product owner's 2026-12-25 decision (99.99%, no exclusion, RTO ≤ 5
   minutes). The ADR and tests use the new targets; the old one is listed under Alternatives considered.
2. **Status is Accepted**, with the availability target recorded as set by the product owner; the PR still asks the
   product owner to confirm the derived database and archive targets.
3. **Table rows are the target contract.** Where current behaviour differs (the 503 body is "Clinic storage
   unavailable" today), the ADR says HA-08 brings it in line rather than claiming it is already true.
