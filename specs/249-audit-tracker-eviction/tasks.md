# #249 tasks

- [x] T0 Read the plan, constitution and issue; reproduce on `8aeeea2` with the issue's sequence (`evidence/reproduce.mjs` → `evidence/reproduction.log`: 1,000 keys, 0 live).
- [x] T1 Spec Kit: `spec.md`, `clarify.md`, `plan.md`, `tasks.md`.
- [x] T2 Red, unit (AC1, AC2, AC3): `test/audit-tracker-eviction-unit.test.js`, 8 tests with a controlled clock (turnover, per-call bound, boundary, quiet period, cap, thresholds and separation, backwards clock, settings and metrics families).
- [x] T3 Red, integration (AC1, AC2, AC3): `test/audit-tracker-eviction-integration.test.js`, 40 sessions turned over through the HTTP chat route and the real `lib/tools.js` session tools, then a heavy session with 21 reads.
- [x] T4 Red, end-to-end (AC1, AC2, AC3): `test/audit-tracker-eviction-e2e.test.js`, a spawned `node server.js` with metrics, 12 sessions over a cap of 8, a quiet period, a heavy session's alert line.
- [x] T5 Run T2 to T4 on the base and save `evidence/red.log`; commit `test: red tests for #249`.
- [x] T6 Implement `createAudit`'s bounded tracker, `trackerStats`, `sweepTracker`, `auditTrackerSettings` (`lib/audit.js`).
- [x] T7 `auditTrackerFamilies` (`lib/metrics.js`); wire `start()` and `scrapeMetrics` (`server.js`).
- [x] T8 Docs: `docs/devops/metrics.md`, `.env.example`.
- [x] T9 Green: the new tests plus the touched modules' existing tests → `evidence/green.log`.
- [x] T10 Gates: `node scripts/audit-gate.js`, `git diff --check r22/plan...HEAD` → `evidence/gates.log`.
- [x] T11 `converge.md`.
