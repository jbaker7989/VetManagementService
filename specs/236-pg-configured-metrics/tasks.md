# Tasks: #236 Configured PostgreSQL pool and retry metrics

## Phase 1: Setup and specification
- [x] T1 Read `AGENTS.md`, the constitution, the round 16 plan (workflow and #236), `gh issue view 236`, `lib/storage/select.js`, `lib/metrics.js`, the adapter's `metrics()`, `docs/devops/metrics.md`. Verified the base `397714a`.
- [x] T2 `spec.md`: story, defect, AC1–AC3 verbatim, FR1–FR5, clarify Q1–Q5, checklist. `plan.md`: design and decisions D1–D4.
- [x] T3 Analysis (below), run before implementation.

## Phase 2: Tests first (red), AC1–AC3
- [x] T4 [AC1, AC2, AC3] Unit `test/pg-configured-metrics-unit.test.js` (7 tests).
- [x] T5 [AC1, AC2, AC3] Integration `test/pg-configured-metrics-integration.test.js` (3 tests; 2 need `VET_PG_TEST_URL`).
- [x] T6 [AC1, AC2, AC3] E2E `test/pg-configured-metrics-e2e.test.js` (1 test; Docker).
- [x] T7 Red run saved in `evidence/red.log`: 11 tests, 1 pass (the SQLite regression), 10 fail because the lazy authority has no `metrics()` and the database source is absent.

## Phase 3: Implementation (green)
- [x] T8 [AC1, AC2] Add `metrics()` to the lazy authority in `lib/storage/select.js` (FR1–FR3).
- [x] T9 [AC2] `docs/devops/metrics.md`: a missing-values row for closed or failed PostgreSQL storage.
- [x] T10 Green: targeted, related and full `npm test` with and without `VET_PG_TEST_URL`, saved in `evidence/green.log`.
- [x] T11 Coordinator review: one ordered LIFO teardown per test (#241). The app or server stops, then the store and its pool, then the fixture pool, then the database or container is dropped. The order holds on success and on assertion failure.

## Phase 4: Convergence
- [x] T12 `converge.md`.
- [x] T13 Codex integration finding: an unhandled 57P01 in integration teardown after the forced drop. Reproduced test-first (stress 10/40 failed). Fixed with a bounded backend wait, a non-forced drop and tolerant ended pools. Stress 0/80. Evidence in `evidence/teardown.log`.

## AC-to-test map
| AC | Level | File | Test |
| --- | --- | --- | --- |
| AC1, AC3 (delegation) | Unit | `test/pg-configured-metrics-unit.test.js` | `the configured lazy PostgreSQL authority exposes metrics() and delegates to the adapter` |
| AC2, AC3 (one pool) | Unit | same | `repeated metrics() reads reuse the selector's one pool and authority` |
| AC1 (collector, 0 vs value, no URL) | Unit | same | `the collector reads the configured authority's pool and retry metrics and marks the database source up` |
| AC2 (closed) | Unit | same | `a closed configured authority reports the database source down with no pool or retry samples` |
| AC2 (startup failure) | Unit | same | `a configured authority that fails to start reports the database source down without error text` |
| AC2 (misbound) | Unit | same | `an unverified clinic binding never reads the configured authority's metrics` |
| AC2 (SQLite) | Unit | same | `SQLite selects no authority, so the collector reports no database source and no vet_db samples` |
| AC1, AC2, AC3 (real selector, real retry, own pool, closed) | Integration (PostgreSQL 16) | `test/pg-configured-metrics-integration.test.js` | `the configured selector's PostgreSQL authority exports its own pool, a real retry and the database source` |
| AC2 (wrong clinic) | Integration (PostgreSQL 16) | same | `a PostgreSQL volume bound to another clinic reports no pool or retry samples` |
| AC2 (unavailable) | Integration (real driver) | same | `unreachable configured PostgreSQL storage reports the database source down without connection details` |
| AC1, AC2, AC3 (production entry point, no credentials or IDs) | E2E (PostgreSQL 16 TLS) | `test/pg-configured-metrics-e2e.test.js` | `production server.js on configured PostgreSQL exports pool samples, retry counters and the database source without credentials or identifiers` |
| Regression | existing | `test/obs01-metrics-*.test.js`, `test/obs03-slo-alerts-*.test.js`, `test/storage-selection-integration.test.js`, `test/storage-postgres-e2e.test.js`, `test/postgres-authority.test.js`, `test/production-storage-e2e.test.js`, `test/pg-connection-loss-*.test.js` | unchanged, passing |

## Analysis (Spec Kit analyze)
- Coverage: every AC has unit, integration and e2e tests. Every FR has at least one test (FR1 T4; FR2 T4 and T5 via `pg_stat_activity`; FR3 T4 and T5 closed; FR4 T4 and T5; FR5 T4, T5 and T6).
- Consistency: the plan changes only `select.js`, and the tasks touch no `server.js`, `lib/store.js` or `lib/agentSession.js` sections (round 16 ownership). There is no migration.
- Ambiguity resolved in clarify: pre-open scrape (Q1), unreachable but binding cached (Q2), selector vs memo (Q3).
- Out of scope: #237 scrape overlap.
