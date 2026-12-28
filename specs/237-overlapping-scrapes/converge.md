# Converge: #237 Overlapping healthy metric scrapes report sources down

**Branch:** `r21/237-overlapping-scrapes` from `r21/plan` (`6f03e56`). **Node:** v24.20.0. **Host:** Darwin arm64.

## Reproduction (proven on `6f03e56`, `evidence/repro.log`)
The issue's mechanism reproduces exactly. Scrape A holds a healthy binding read; scrape B shares the `inflight` map and answers `vet_metrics_source_up{source="clinic_binding"} 0` with no clinic gauges; the read then succeeds and A answers `1` with the gauges. No error occurred and the binding read ran once. The same early return makes B report `approvals`, `jobs` and `snapshots` down while their held reads are healthy (`evidence/repro2.mjs`).

## Change
| File | Change |
| --- | --- |
| `lib/metrics.js` | `measure()` awaits an in-flight query for its source (`within(existing, timeoutMs)`) instead of reporting it down; a new query is started only when none is in flight; the settle handler removes the entry only while it is still that query. Comment updated. |
| `test/metrics-overlap-unit.test.js`, `test/metrics-overlap-integration.test.js`, `test/metrics-overlap-e2e.test.js` (new) | The story's tests. |
| `test/helpers/held-read-hooks.js`, `test/helpers/held-read-store.js` (new) | Test-only `--import` seam: holds clinic authority reads in a spawned server while a hold file exists. |
| `server.js`, `docs/`, behaviour-digest inputs | Untouched. |

Every source in `METRIC_SOURCES` goes through the same `measure()`, including the #236 pool metrics (`database`). Shared values are only read; per-scrape state stays in each scrape's `up` map. `vet_credential_expiry_seconds` (#192) does not use `inflight`.

## AC-to-test matrix
| AC | Level | Test | File | Red (`evidence/red.log`) | Green |
| --- | --- | --- | --- | --- | --- |
| AC1, AC3 | Unit | `237 unit AC1/AC3: source state decision table (in flight or not, settles before or after this scrape's timeout, success or failure)` | `test/metrics-overlap-unit.test.js` | fail | pass |
| AC1 | Unit | `237 unit AC1: each scrape keeps its own deadline on a shared query` | same | fail | pass |
| AC1 | Unit | `237 unit AC1: waiters on a shared source all see the same unmodified value` | same | fail | pass |
| AC2 | Unit | `237 unit AC2: overlapping scrapes never start a second query per source, and a timed-out query is not repeated while it is pending` | same | pass (guard) | pass |
| AC2 | Unit | `237 unit AC2: the inflight entry is cleared when the query settles, on success and on failure, and never clears a newer query` | same | fail | pass |
| AC2 | Unit | `237 unit AC2: a shared binding failure leaves out the clinic gauges for every waiting scrape` | same | fail | pass |
| AC1, AC2, AC3 | Integration | `237 integration AC1: overlapping scrapes on a real clinic authority share a held healthy binding read and both report the clinic gauges` (SQLite; PostgreSQL 16 with `VET_PG_TEST_URL`) | `test/metrics-overlap-integration.test.js` | fail | pass (SQLite and PostgreSQL) |
| AC2, AC3 | Integration | `237 integration AC2: a binding read held past both timeouts reports both scrapes down with one query, and a later scrape reads again once it settles` | same | pass (guard) | pass (SQLite and PostgreSQL) |
| AC1, AC3 | End-to-end | `237 e2e AC1/AC3: two simultaneous authenticated scrapes of a spawned server share held reads and both carry the clinic gauges` | `test/metrics-overlap-e2e.test.js` | fail (`scrape 2: approvals up`, 0) | pass |

The two "pass (guard)" tests cover AC2 behaviour that already held (timeouts, the one-query bound, binding still required); they guard against the fix loosening it.

## Evidence
- `evidence/repro.log`, `evidence/repro.mjs`, `evidence/repro2.mjs`: the reproduction on `6f03e56`.
- `evidence/red.log`: tests 9, pass 2, fail 7 (commit `test: red tests for #237`).
- `evidence/green.log`: tests 9, pass 9, fail 0.
- `evidence/gates.log`: SQLite targeted run 54 tests (50 pass, 4 PostgreSQL skips); PostgreSQL 16 run 26/26; `node scripts/audit-gate.js` exit 0; `git diff --check r21/plan...HEAD` clean; two mutation checks red.

## Findings not fixed
| Severity | Finding |
| --- | --- |
| Nit | With a stuck source, every overlapping scrape now waits up to `VET_METRICS_SOURCE_TIMEOUT_MS` for it (as the first scrape already did) instead of answering at once. The measured phases run in series (binding, the clinic group, database, catalog, models), so a scrape with several stuck sources can take a few timeouts. That is today's bound for the owning scrape, so the default (2 s) stays inside Prometheus's 10 s scrape timeout, but an operator who raises the source timeout should keep the scrape timeout above it. |
| Nit | The end-to-end test slows clinic authority reads, not the binding read: a spawned server with a configured clinic verifies and caches its binding at startup. The held binding itself is raced at integration level on SQLite and PostgreSQL. |
