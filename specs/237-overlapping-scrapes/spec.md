# #237 Overlapping healthy metric scrapes report sources down

**Issue:** [#237](https://github.com/jbaker7989/VetManagementService/issues/237) · **Labels:** bug, deterministic, P2 · **Points:** 3 (plan).
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-21.md`, item 3. **Base:** `r21/plan` at `6f03e56`.
**Production scope:** `lib/metrics.js`, `collectOperationalGauges` (its `measure()` single flight). Nothing else.

## Story
As an operator, I want overlapping Prometheus scrapes to share an in-flight metrics read without reporting a healthy clinic as unavailable.

## The proven defect
`measure()` keeps one query per durable source in the caller's `inflight` map (server.js keeps one map, `metricsInflight`, across scrapes). A scrape that finds its source already in flight sets `vet_metrics_source_up{source} 0` and returns `null` without waiting, even when the shared query is healthy and settles well inside the scrape's own timeout.

Reproduced on `6f03e56` with the production collector, a real SQLite clinic authority and a controllable successful binding read (`evidence/repro.log`):

| Step | Action | Result |
| --- | --- | --- |
| 1 | Scrape A starts; the healthy binding read is held | A owns `inflight["clinic_binding"]` |
| 2 | Scrape B starts with the same `inflight` map | B finds the source in flight |
| 3 | B answers | **`clinic_binding 0`**, no `vet_approval_queue_depth`, no `vet_agent_jobs` |
| 4 | The binding read succeeds (no error anywhere) | A answers `clinic_binding 1` and the clinic gauges |

The same rule applies to every source. With no binding and `authority.read` held, B reports `approvals`, `jobs` and `snapshots` down while A reports them up (`evidence/repro.log`, second script). The binding read was called once, so the single-flight bound itself works; only the waiting is wrong.

## Acceptance criteria (verbatim from the issue)
- **AC1.** Overlapping scrapes share the same in-flight source operation and each gets its result when that operation succeeds within its timeout.
- **AC2.** Genuinely slow or failing operations still time out, produce appropriate missing gauges and cannot multiply pending datastore queries. Clinic binding remains required.
- **AC3.** Unit coverage verifies the source state decisions. Integration coverage races overlapping scrapes with shared storage. End-to-end coverage sends simultaneous authenticated requests and confirms the expected metrics in both responses.

## Required automated tests
| AC | Level | Test | File |
| --- | --- | --- | --- |
| AC1, AC3 | Unit | `237 unit AC1/AC3: source state decision table (in flight or not, settles before or after this scrape's timeout, success or failure)` | `test/metrics-overlap-unit.test.js` (new) |
| AC1 | Unit | `237 unit AC1: each scrape keeps its own deadline on a shared query` | same |
| AC2 | Unit | `237 unit AC2: overlapping scrapes never start a second query per source, and a timed-out query is not repeated while it is pending` | same |
| AC2 | Unit | `237 unit AC2: the inflight entry is cleared when the query settles, on success and on failure, and never clears a newer query` | same |
| AC2 | Unit | `237 unit AC2: a shared binding failure leaves out the clinic gauges for every waiting scrape` | same |
| AC1, AC2, AC3 | Integration | `237 integration AC1: overlapping scrapes on a real clinic authority share a held healthy binding read and both report the clinic gauges` | `test/metrics-overlap-integration.test.js` (new) |
| AC2, AC3 | Integration | `237 integration AC2: a binding read held past both timeouts reports both scrapes down with one query, and a later scrape reads again once it settles` | same |
| AC1, AC3 | End-to-end | `237 e2e AC1/AC3: two simultaneous authenticated scrapes of a spawned server share held reads and both carry the clinic gauges` | `test/metrics-overlap-e2e.test.js` (new, with `test/helpers/held-read-hooks.js` and `test/helpers/held-read-store.js`) |

Existing regression coverage: `test/obs01-metrics-unit.test.js`, `test/obs01-metrics-integration.test.js`, `test/obs03-slo-alerts-unit.test.js`, `test/pg-configured-metrics-unit.test.js`, `test/pg-configured-metrics-integration.test.js` (the other users of `collectOperationalGauges`).
