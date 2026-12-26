# Plan: #179 HA-03 coordinated scheduled work

## Design
- `lib/leases.js`: new lease kind `schedule`; pure `slotOf`, `slotEnd`, `decideScheduledTick(row, now, intervalMs)`
  → `{ action: "claim", fence, expiresAt: slotEnd }` when the row is absent/released/expired, otherwise `skip`.
- `lib/scheduledWork.js` (new): `createScheduler({ authority, clinicId, before, diagnostics, timers })`
  - `claim(name, intervalMs)`: one `authority.write` reading `t.now()` and the named lease, then `putLease` or null.
  - `fence(t, claim)`: inside a caller's write, throws `LEASE_FENCED` unless `holds(row, claim, t.now())`.
  - `check(claim)`: `fence` in its own write (multi-step boundaries).
  - `tick(name, intervalMs, work)`: `before()` (clinic binding) → claim → `work(claim)`; result `ran|skipped|fenced`;
    no overlapping ticks of one job in-process.
  - `every(name, intervalMs, work)`: unref'd timer every `intervalMs / 4`. `stop()` clears timers, awaits in-flight.
  - `catalogRefreshJob({ syncPointer, check, processFlags })`: the catalog winner's ordered steps (AC1-R).
- `lib/backups.js` / `lib/store.js`: `snapshot(trigger, { fence })`, fence checked first in the insert transaction.
- `server.js` (`start()` only, plus a `{ processFlags }` option on `app.locals.refreshCatalog`):
  scheduler with `before: ensureClinicBinding`; `scheduled-snapshot` (BACKUP_INTERVAL_MS), `expired-sweep` and
  `catalog-refresh` (VET_RECOVERY_INTERVAL_MS) leased; `followCatalog` (readiness bootstrap + pointer) and clock sampling
  stay per process; startup recovery runs one leased sweep tick; drain stops the scheduler; shutdown awaits
  `scheduler.stop()` before the explicit shutdown snapshot.

## Interfaces kept
`createApp` is unchanged apart from `refreshCatalog({ processFlags = true })` (default unchanged). Readiness, `/health`,
follower catalog refresh, snapshot retention and trigger semantics are unchanged. No schema migration: the `leases`
table already exists on both adapters.

## Risks
- Single replica cadence: runs happen once per epoch-aligned slot (first check in the slot), so spacing varies by up to
  a quarter interval instead of exactly one interval from start.
- Each replica now makes 4 small lease writes per interval per job (12 per recovery interval at most).
