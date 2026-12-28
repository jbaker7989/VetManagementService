# #249 plan

## Design
`lib/audit.js`, `createAudit`:
- New options: `maxTrackedKeys = 10_000` and `sweepBatch = 32`. `windowMs`, `bulkReadThreshold` and `mutationThreshold` keep their defaults.
- `recent` stays a `Map` from `${kind}:${sessionId}` to ascending stamps. Its order becomes touch order: each touch deletes the key and sets it again.
- `sweep(at)`: walks from the oldest-touched end, visits at most `sweepBatch` keys, deletes each key whose newest stamp is `>= windowMs` old (an `expired` eviction), and stops at the first live key. It returns the number visited.
- `countRecent(kind, sessionId, threshold)`: reads the clock once, takes and removes the key's previous stamps, sweeps, filters the previous stamps with the unchanged `at - t < windowMs`, appends `at`, keeps only the newest `threshold + 1`, evicts the oldest-touched key if a new key would exceed the cap (a `capacity` eviction), and sets the key. It returns the count, so the alert decision is unchanged.
- New methods: `trackerStats()` → `{ keys, stamps, maxTrackedKeys, sweepBatch, evictions: { expired, capacity }, maxVisitedPerCall }` (no session values), and `sweepTracker()`, one bounded sweep that returns the keys visited.
- New exports: `AUDIT_TRACKER_DEFAULTS` and `auditTrackerSettings(env)`, which reads `VET_AUDIT_WINDOW_MS` and `VET_AUDIT_TRACKER_MAX_KEYS` through `positiveIntEnv`.

`lib/metrics.js`: `auditTrackerFamilies(stats)` gives the `vet_audit_tracker_keys` gauge and the `vet_audit_tracker_evictions_total{reason}` counter. With no stats it gives the families with no samples.

`server.js`:
- `start()` builds its audit with `createAudit(auditTrackerSettings(process.env))`, so an invalid value stops startup.
- `scrapeMetrics` calls `audit.sweepTracker?.()` and appends `auditTrackerFamilies(audit.trackerStats?.())`. Optional calls keep test doubles of `audit` working.

Docs: `docs/devops/metrics.md` (the two families) and `.env.example` (the two settings).

## Risks
- A cap eviction drops a live window (see clarify C7). It is counted and bounded.
- The scrape sweep mutates tracker state. This is intended housekeeping, bounded at 32 keys.

## Verification
The red tests listed in `spec.md` and `tasks.md`; then green on those tests plus the touched modules' existing tests (`operational-log-*`, `phase3`, `redteam`, `obs01-metrics-*`, `metrics-overlap-*`, `strict-env`); the audit gate; `git diff --check r22/plan...HEAD`. No PostgreSQL is needed: the tracker is process memory.
