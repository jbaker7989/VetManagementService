# Converge: #186 OBS-01 operational metrics

## AC → test
| AC | Unit (`test/obs01-metrics-unit.test.js`) | Integration (`test/obs01-metrics-integration.test.js`) | End-to-end (`test/obs01-metrics-e2e.test.js`) |
|---|---|---|---|
| AC1 / I1 Prometheus scrape, fail closed, auth, all families, durable gauges bounded with timeouts, missing-value semantics | "exposition prints a measured zero, omits a missing value…", "metrics are off unless VET_METRICS_ENABLED is exactly true…", "a durable source that hangs or fails is down within its timeout…", "job states outside the vocabulary…", "retryTransaction reports each … retry", "provider attempts … cost only when measured" | "HTTP, queue, job and provider activity is scraped by operators only…" (real HTTP/SQLite, real provider pool with a fake provider, approval queue, jobs, snapshot, archive checkpoint backlog, denial matrix, disabled 404); "during a storage outage…" (machine scrape 200 with source_up 0, staff 503/refused, ≤1 stuck query per source); "(PostgreSQL 16) stateStats aggregates, pool state and retry counters" | spawned `node server.js`: every family declared, nonzero HTTP, approval depth and oldest age, queued job, snapshot and catalog age; reader credential refused |
| AC2 / I2 controlled label vocabularies, fixed unknown-route bucket, no identifiers, paths, queries, prompts, values or exception text | "HTTP labels are bounded…" (raw path, query, header-injection, 400 generated templates), "provider attempts use registry agents…", "a durable source that hangs or fails…" (no exception text), "job states outside the vocabulary…" | synthetic patient, owner, visit, session and staff ids in paths, queries and malformed bodies; parameterized route `/api/patients/:id/contact`; `unmatched` 404; refused 403 counted; route labels template-shaped; no tokens | malformed JSON with prompt text, unknown subpath with an owner query; no synthetic value in the exposition or the logs |

## Results
- Targeted: 11/11 pass with PostgreSQL 16 (`evidence/green.log`).
- `npm test` with `VET_PG_TEST_URL` set: 1573/1573 pass, 0 skipped.
- `npm test` on SQLite only: 1468 pass, 30 skipped (PostgreSQL), 1 fail. The failure is `test/agent-workflow-integration.test.js` "approve-versus-expiry race" ("timed out waiting for three proposals") under full-suite load. It passes 3/3 on its own and does not touch metrics. It is **distinct from #217**, whose scope is `test/durable-state-*.test.js` only. No open issue covers this agent-workflow expiry timing failure, so it needs its own issue.
- `node scripts/audit-gate.js`: no findings. `git diff --check`: clean.
- Red evidence: `evidence/red.log` (missing module and unknown scope before implementation; mutation red for the outage follow-up).

## Review follow-up (Codex): clinic binding before durable gauges
- Finding: the early machine scrape skipped clinic binding but read durable gauges from the live store, so a misbound volume could report another clinic's queue, job and snapshot counts.
- Fix: `collectOperationalGauges({ binding })` runs `ensureClinicBinding` first under the per-source single flight and timeout (source `clinic_binding`). Until it succeeds, no clinic gauge is read and the approvals, jobs, snapshots, archive and database sources report 0. Process counters and catalog age are still served.
- Tests: "a volume bound to another clinic serves process counters only, never its durable counts" (real HTTP, a synthetic volume bound to `south`, deployment configured for `north`, three scrapes) and "a hanging clinic binding check is bounded and coalesced across scrapes" (5 scrapes, each under 2 s, one binding call). Red: `evidence/red-binding.log`. Green: 13/13 targeted.

## Decisions and notes
- The machine `metrics-read` scrape runs after the same request guard (`checkApi`: host, origin and bearer) but before the clinic binding, reference data and catalog middleware. It therefore still answers during a storage outage (coordinator follow-up). Staff, and machines without the scope, keep the full API chain and stay fail closed.
- Durable sources are single flight per app (`inflight`). A query still stuck from an earlier scrape makes later scrapes report that source down without queueing another read.
- `tx.stateStats` is now part of the declared authority port (`AUTHORITY_TX_METHODS`) and the storage contract. Its fields come from an allowlist and are never taken from input.
- `proposedAt` is a new field on stored proposals. #151 owns `baseVersion` and action capture in `approvalGate.js`, and the coordinator said `proposedAt` is kept there. Legacy rows count toward depth only.
- Provider usage is summed over each attempt's assistant messages in `failoverSession.js`, which every agent (clinic, Rx, specialists) uses. Cost is counted as measured only when every report in the attempt carried one.
- The HTTP middleware and route are separate from the scheduled code that #179 owns. No scheduler lines were changed.
- Not run here: eval replays as separate commands (the in-suite CLI replay test passed), browser, Docker and archive suites. Those belong to Codex's integration checks.
