# #249 Tool anomaly counters keep expired session windows

**Issue:** [#249](https://github.com/jbaker7989/VetManagementService/issues/249) · **Labels:** bug, P2 · **Estimate:** 3 points (round 22 plan).
**Plan:** `docs/product/02-planning-and-alignment/plan-dev-round-22.md`, item 1.
**Working area:** `lib/audit.js` (`createAudit`'s `recent` map), plus the metrics exposition of its size (`lib/metrics.js`, `server.js`'s scrape and `start()`).

## Story
As a service operator, I want the in-memory tool anomaly tracker to retain only active windows, so ordinary session turnover does not grow every replica's memory for the lifetime of the process.

## The proven defect
`createAudit` keeps `recent`, a `Map` from `${kind}:${sessionId}` to the timestamps inside `windowMs`. A key's stamps are filtered only when the same key is touched again, so a session that stops calling keeps its key for the life of the process.

Reproduced on the plan base `8aeeea2` with the issue's sequence (`evidence/reproduce.mjs`, `evidence/reproduction.log`): a synthetic clock, a no-op sink, a 100 ms window, one `find_patient` diagnostic for each of 1,000 unique synthetic sessions, the clock advanced 101 ms after each call. The tracker map, found by instrumenting `Map.prototype.set`, holds **1,000 keys with 0 live windows**: `{"trackerMaps":1,"keys":1000,"liveWindows":0}`.

A second, smaller growth: a window that stays active keeps every stamp inside `windowMs`, so one busy session holds as many stamps as it makes calls in a window, although only `threshold + 1` of them can change the alert decision.

## Acceptance criteria (verbatim from the issue)
- **AC1.** Expired, inactive session windows are evicted through a bounded cleanup strategy. Define what bounds state at peak cardinality and how individual request work is kept bounded.
- **AC2.** Preserve the configured read and mutation thresholds for active sessions and keep kinds and sessions separate. Document behavior at the exact window boundary and after a long quiet period.
- **AC3.** Add unit coverage with a controlled clock, integration coverage through real tool diagnostics, and an end-to-end test demonstrating session turnover and normal anomaly alerts in a running service.

## Defined behaviour (answers AC1 and AC2; see `clarify.md`)
- **State at peak cardinality** is bounded by `maxTrackedKeys` (default 10,000; `VET_AUDIT_TRACKER_MAX_KEYS`, 1 to 1,000,000) keys, each holding at most `threshold + 1` stamps (21 for reads, 6 for mutations with the defaults). Over the cap, the oldest-touched key is evicted first and counted as a `capacity` eviction.
- **Per-request work** is bounded: each tool call visits at most `sweepBatch` (32) keys from the oldest-touched end of the map, plus at most one cap eviction. The sweep stops at the first live key. Each scrape of `/api/metrics` runs one more bounded sweep.
- **Window boundary:** a stamp exactly `windowMs` old is outside the window (`now - t < windowMs`, unchanged). A key whose newest stamp is exactly `windowMs` old is expired and may be evicted.
- **After a long quiet period** every key is expired. Expired stamps never count, so the first new call for any session starts a fresh window. The expired keys are evicted, `sweepBatch` at a time, by the next calls or scrapes: a full cap of 10,000 keys drains within 313 calls or scrapes.
- **Unchanged:** `bulkReadThreshold` (20), `mutationThreshold` (5), `windowMs` default (60 s), the two kinds (`bulk_reads`, `repeated_mutation_proposals`), per-session separation, the alert fields, and an alert on every call over the threshold.
- **Metrics (no session values):** `vet_audit_tracker_keys` (gauge) and `vet_audit_tracker_evictions_total{reason="expired"|"capacity"}` (counter).

## Required automated tests
| AC | Level | Test | File |
| --- | --- | --- | --- |
| AC1, AC3 | Unit | the issue's 1,000-session turnover leaves at most one key, and a sweep leaves none (also observes the real Map) | `test/audit-tracker-eviction-unit.test.js` |
| AC1, AC3 | Unit | per-call work is bounded by sweepBatch, and an expired backlog drains over later calls | same |
| AC2, AC3 | Unit | a stamp exactly windowMs old is outside the window, for counting and for eviction | same |
| AC2, AC3 | Unit | after a long quiet period the tracker empties and the first call starts a fresh window | same |
| AC1, AC3 | Unit | the hard cap evicts the oldest-touched key first and counts it (and a cap of 1) | same |
| AC2, AC3 | Unit | thresholds, kinds and sessions are unchanged, and each window holds at most threshold + 1 stamps | same |
| AC2 | Unit | a clock that goes backwards keeps the window and never throws | same |
| AC1 | Unit | tracker settings from the environment are strict, and the metrics families carry no session value | same |
| AC1, AC2, AC3 | Integration | session turnover through real tool calls (HTTP chat route, real `lib/tools.js` session tools, real store) keeps the tracker bounded, and a heavy session still alerts | `test/audit-tracker-eviction-integration.test.js` |
| AC1, AC2, AC3 | End-to-end | a running `node server.js` keeps the tracker bounded through session turnover (metrics scrape), empties it after a quiet period, and still writes the heavy session's `bulk_reads` alert line with no record value | `test/audit-tracker-eviction-e2e.test.js` |

Existing regression coverage: `test/operational-log-unit.test.js`, `test/operational-log-integration.test.js`, `test/phase3.test.js`, `test/redteam.test.js`, `test/obs01-metrics-unit.test.js`, `test/obs01-metrics-integration.test.js`.
