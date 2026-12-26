# Spec: HA-03 run scheduled background work once across replicas (#179)

**Feature:** #170 HA-001 · **Depends on:** #178 HA-02 (transaction time `t.now()`) · **Round plan:**
`docs/product/02-planning-and-alignment/plan-dev-round-12.md`, section "#179 Coordinate scheduled work across replicas".

## User story
As an operator, I want scheduled snapshots and sweeps to run once per interval for the clinic, not once per replica.

## Acceptance criteria (issue checklist, verbatim)
- **I1.** Scheduled snapshots, the expired-lease sweep and the catalog refresh check each take a named database lease
  before running; other replicas skip that tick.
- **I2.** A test with three app instances shows one scheduled snapshot per interval and normal retention.
- **I3.** Losing the lease holder hands the work to another replica within one interval.

## Acceptance criteria (round plan, traceable IDs)
- **AC1** (I1). Put scheduled snapshots, periodic expired-work sweeps and catalog refresh checks behind distinct,
  clinic-scoped database lease names. Use database transaction time and adapter primitives to arbitrate eligible ticks.
  Define ownership, expiry, fencing and startup/shutdown behavior explicitly. Skipped ticks must produce no scheduled
  side effects. Keep readiness bootstrap and per-process catalog view synchronization functional on followers.
- **AC2** (I2). Run three independent app instances against one PostgreSQL authority. Capture durable snapshot counts per
  interval and verify existing retention. Preserve the explicit shutdown snapshot behavior and distinguish its trigger in
  the assertions.
- **AC3** (I3). Simulate a lost holder and prove another replica takes over within one interval. Include slow or paused
  holders, database errors, and the possibility of a stale holder returning after expiry. Keep claims durable and keep
  retry/effect boundaries explicit.
- **AC1-R** (coordinator review, msg_8ff90a600ac3). Scheduled claims fail closed until the clinic binding check succeeds
  (including the first scheduled snapshot after startup). The catalog refresh winner synchronizes its in-process catalog
  pointer (without flag processing) before processing flags. Follower pointer refresh, readiness and safety behavior
  are unchanged.

## Clarifications
- **C1 What is "one per interval"?** Transaction time is divided into epoch-aligned slots of the job's interval
  (`floor(t.now() / intervalMs)`). Each slot is claimed at most once per job and clinic. Replicas check each job 4 times
  per interval, so the first check in each slot claims it and a lost holder is replaced within one interval.
- **C2 Which lease primitive?** The store's existing `leases` table (`getLease`/`putLease` on both adapters) with a new
  kind `schedule`, read and written in ONE write transaction on `t.now()` (the database clock on PostgreSQL, #178).
  `authority.acquireLock` (#140) is a mutual-exclusion lock, not a per-interval claim: a replica would take it right after
  another released it and repeat the work in the same interval, so it is not used here.
- **C3 Lease names.** `"<clinic>:scheduled-snapshot"`, `"<clinic>:expired-sweep"`, `"<clinic>:catalog-refresh"`
  (`unbound` when no `VET_CLINIC_ID` is configured; a bound volume still verifies its binding first, AC1-R).
- **C4 Which catalog work is leased?** The durable part: catalog flag processing for the database's active version (the
  only clinic-scoped write). Reference-data readiness bootstrap (`ensureReferenceData`) and the per-process catalog
  pointer (`refreshCatalog({ processFlags: false })`) stay on every replica's recovery interval, unleased.
- **C5 Shutdown snapshot.** Unleased and explicit (trigger `shutdown`); it runs after `scheduler.stop()` has cleared
  timers and waited for in-flight ticks. It never takes or consumes a scheduled claim.
- **C6 Snapshot dedupe.** Unchanged: a process skips writing a row when its own last snapshot has the same state
  (`lastKey`), and the `system.snapshot` audit event is still recorded with `recordCount: 0`.
- **C7 Effect boundaries.** Snapshots: the claim is fenced inside the snapshot's own write transaction (no row, no
  evidence when fenced). Expired-work sweep: the claim is checked before each step (runs recovery, delivery recovery,
  durable-state + approval expiry); each step already arbitrates its own rows exactly once (#17, #139). Catalog flags:
  the claim is checked before processing; processing itself is idempotent per version inside its transaction.
- **C8 Errors.** A failed claim (database error, unverified binding) runs nothing and the next check retries. A job that
  fails after claiming keeps its claim; the slot is not retried by another replica, the next slot is.
