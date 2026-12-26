# Converge: #179 HA-03 coordinated scheduled work

**Worktree:** `r12-179` from `origin/main` 57f4870 · **Depends on:** #178 HA-02 (`t.now()`).

## Acceptance criteria → tests (all pass; see `evidence/green.log`)

| AC | What | Tests |
|----|------|-------|
| AC1 / I1 | Distinct clinic-scoped lease names (`<clinic>:scheduled-snapshot`, `:expired-sweep`, `:catalog-refresh`) in the `leases` table (kind `schedule`), claimed in one write on `t.now()`; skipped ticks have no side effects; ownership/expiry/fencing/start/stop defined in `lib/scheduledWork.js`; followers keep readiness bootstrap and catalog pointer refresh | unit 1, 3, 4; integration (SQLite in-process, SQLite 3 processes, PostgreSQL); e2e (readiness of every survivor) |
| AC1-R | Claims fail closed until clinic binding succeeds (incl. first scheduled snapshot); catalog winner syncs its pointer (no flags) before checking its claim and processing flags | unit "claims fail closed…", "the catalog refresh winner syncs…" |
| AC2 / I2 | Three real `server.js` on one PostgreSQL: scheduled snapshot events ≤ intervals + 1 (base: 15 over 5 intervals, `evidence/red.log`), outcomes == durable claims, retention (1 safety row under `BACKUP_MAX_SAFETY_SNAPSHOTS=1`, every scheduled row kept), shutdown snapshots distinguished by trigger and never consuming a claim | e2e `ha03-scheduled-work-e2e` |
| AC3 / I3 | Lost holder (SIGKILL), paused holders (SIGSTOP/SIGCONT, stale return fenced), slow holder fenced at its write, database error claims nothing, failed job keeps its slot; takeover within one interval; durable claims (fence) and explicit effect boundaries | unit 2, 5, 6; integration stale/failing-connection; e2e pause/kill phases |

Three levels: unit `test/ha03-scheduled-work-unit.test.js` (8), integration `test/ha03-scheduled-work-integration.test.js` (3),
end-to-end `test/ha03-scheduled-work-e2e.test.js` (1). Changed existing test: the structural assertion in
`test/durable-state-integration.test.js` now matches `scheduler.every("expired-sweep", recoveryIntervalMs, sweepExpired`.

## Verification
- RED: new tests on base 57f4870: unit/integration fail (no `lib/scheduledWork.js`), e2e fails with
  "15 scheduled snapshot events over 5 intervals (not one per replica)".
- GREEN: targeted 34/34 (PostgreSQL 16); `npm test` SQLite 1469 pass / 31 skip / 0 fail; `npm test` with PostgreSQL
  1574/1574. The e2e passes 3/3 alone and 3/3 under concurrent PostgreSQL load.

## Findings / concerns
1. **Pre-existing PostgreSQL adapter crash (not introduced here; `lib/storage/` unchanged vs base).** When the database
   ends a connection that is checked out inside `authority.write`/`read` while the callback is awaiting (idle in
   transaction: a paused or slow holder, `idle_in_transaction_session_timeout`, an admin kill, failover), the `pg` Client
   emits `error` with no listener and the process exits 1:
   `Unhandled 'error' event` / `error: terminating connection due to idle-in-transaction timeout` / `Emitted 'error'
   event on Client instance` / `severity: 'FATAL', code: '25P03'`; the write promise never settles. Reproduced identically
   on base 57f4870 and on this branch with a standalone script (one write whose callback waits 1.5 s, database timeout
   300 ms). It does not break scheduled-work safety: a crashed holder is a lost holder, its claim expires at the slot end
   and another replica takes the next slot, and it never produces a duplicate. It does hurt availability: a replica dies
   instead of failing one request. The e2e tolerates a resumed replica exiting this way (one orphaned claim per dead
   process) and adds a fresh replica before the kill phase.
2. Without `idle_in_transaction_session_timeout`, a replica paused inside a write keeps the single writer lock and every
   other replica's writes wait for the statement timeout (`STORAGE_BUSY`). The e2e sets the database option; operators
   may want it documented together with finding 1.
3. `test/durable-state-integration.test.js` "two processes cannot both settle one proposal" failed once in 4 local runs
   (0/3 on base): the wall-clock flake that #217 owns.
4. Cadence: one run per epoch-aligned slot on transaction time (checks every interval/4), so the spacing between runs
   varies by up to a quarter interval; each replica makes up to 4 small lease writes per interval per job.
