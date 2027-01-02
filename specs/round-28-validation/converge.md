# Round 28 independent validation: #299, #300 and #302

**Validator:** Claude (independent of the Codex developers). **Branch:** `r28/integration`. **Date:** 2027-01-01 (host time, EST).

## Verdict

| Bug | Verdict | Summary |
| --- | --- | --- |
| #299 | **Accept** | One map and cap per kind; expired windows go first, then the earliest last alert, then the oldest touch. The per-call bound is `sweepBatch` plus one eviction. All ACs tested at three levels, and both mutations go red. |
| #300 | **Accept** | Sessionless calls key on `sha256(JSON.stringify([source, actor.id]))`, with one `anonymous` bucket per kind. Keys are fixed-length and never logged or labelled. All ACs tested at three levels, and the mutation goes red. |
| #302 | **Accept** | `agent-home/mcp/audit.js` reuses `createAudit` and `auditTrackerSettings` from `lib/audit.js`, with no second tracker. The MCP process refuses invalid settings with one timestamped line and runs an unref'd per-window sweep. Both mutations go red. |

No blocker or important findings. Four nits: one is fixed here (V2), and three are to file (V1, V3, V4). Three environment notes (E1 to E3) explain the failed and discarded runs.

## Merge record

| Step | Command | Result |
| --- | --- | --- |
| Base | `git checkout -b r28/integration` at `r28/plan` | `993d9ed` |
| 1 | `git merge --no-ff r28/299-300-tracker-keys` (`6384cd2`: #299, then #300) | `bee5f34`, clean |
| 2 | `git merge --no-ff r28/302-mcp-tracker-settings` (`0ad308e`) | `2dab6fc`, clean |
| 3 | `git fetch origin && git merge --no-ff origin/main` | `origin/main` was still `6f7f931`, already in the base: "Already up to date". Re-fetched before the commit: unchanged. No conflicts. |

#302 added no `lib/audit.js` export. It uses the existing `sweepTracker()`, which #299 made alternate between the two kinds, so there was nothing to reconcile.

All suites ran on `2dab6fc`, the integrated head before this report. The only later change is V2's two comment and doc lines, which were checked with the 7 test files that read them (39 of 39 passed).

## Commands and counts

Node v24.20.0 on macOS, with 10 CPUs. PostgreSQL was a throwaway `postgres:16` container (`r28-validate-pg`) on a random `127.0.0.1` port, with a password from `openssl rand -hex 16` kept only in the scratchpad. TLS was enabled with the image's snakeoil certificate (see E1). The container was removed at the end.

| # | Command | Result | tests / pass / fail / cancelled / skipped | Time |
| --- | --- | --- | --- | --- |
| 1 | `npm ci` | pass | 245 packages added | 3 s |
| 2 | `npm test` (no PostgreSQL) | **pass** | 2357 / 2227 / 0 / 0 / 130 | 224 s |
| 3a | `npm test` with PostgreSQL, **no TLS** (discarded, E1) | fail | 2472 / 2465 / 4 / 1 / 2 | 330 s |
| 3b | `npm test` with PostgreSQL + TLS (discarded, E2: host sleep, Docker VM clock 82 s behind, my concurrent mutation runs) | fail | 2473 / 2444 / 18 / 9 / 2 | 897 s |
| 3c | the same (stopped, E2: hung in `legacy-history-e2e` across host deep sleep; see V3) | killed | about 1,037 results, then no output for 1.5 h | — |
| 3d | `caffeinate -ims timeout 1800 npm test` with PostgreSQL + TLS, **run 1** | 1 known flake | 2473 / 2470 / 1 / 0 / 2 | 242 s |
| 3d′ | rerun of the flake: `node --test test/ha03-scheduled-work-e2e.test.js` | pass | 1 / 1 / 0 / 0 / 0 | — |
| 4 | the same, **run 2 under 8 busy loops** (`node -e 'for(;;){}'` ×8; load average rose to 80) | 1 known flake | 2473 / 2470 / 1 / 0 / 2 | 302 s |
| 5 | `npm run test:storage-guard` with PostgreSQL | 1 known flake; **storage write check passed (247,934 records)** | 2473 / 2470 / 1 / 0 / 2 | 260 s |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | **pass** | 36 cases, capture 100 %, safety 100 % | 6 s |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | **pass** | 24 cases, citation fidelity 24/24 | 1 s |
| 8 | `QA_CHROME=".../Google Chrome" npm run test:browser` | **pass** | 71 / 71 / 0 / 0 / 0 | 24 s |
| 9 | `npm run test:docker`, run from a `git archive HEAD` extract with its own `npm ci` | 1 extract artifact (E3) | 33 / 32 / 1 / 0 / 0 | 241 s |
| 9′ | `node --test --test-concurrency=1 --test-timeout=300000 test/docker/pipeline.docker.test.js` in the same extract after `git init` (no worktree mount) | **pass** | 3 / 3 / 0 / 0 / 0 | — |
| 10 | `npm run test:archive` with PostgreSQL | **pass** (the suite starts and removes its own fixture container) | 19 / 19 / 0 / 0 / 0 | 23 s |
| 11 | `node scripts/audit-gate.js` | **pass** | no unallowlisted high or critical advisories | — |
| 12 | `git diff --check r28/plan...HEAD` | **pass** | no output | — |
| 13 | `actionlint` (1.7.12) | **pass** | no output | — |

**The known flake in 3d, 4 and 5 is #242** (`HA-03 e2e (PostgreSQL): three replicas take one scheduled snapshot per interval and hand over on holder loss`, asserting `shutdowns.every((event) => event.metadata.recordCount === 1)`). It passed on its isolated rerun. It doesn't touch the audit tracker or the MCP server. It failed in all three clean full PostgreSQL runs on this host, so #242 deserves the coordinator's attention (see V5).

**#251 speed-up under load:** `29 end-to-end: CLI replays every golden case` took 37.7 s in run 1 and 34.7 s in the loaded run 2. #251's original report had the same replay hitting its 180 s outer timeout under suite load. `251 end-to-end: the replay CLI uses spare workers forked ahead of their cases` took 15.4 s unloaded and 20.2 s loaded.

Round 28's own 27 tests passed in every full run: 2, 3d, 4 and 5. In the loaded run, the #302 idle-sweep e2e (600 ms real idle) passed in 876 ms, and #299's e2e in 8.6 s.

## Behaviour digests

| | `main` 6f7f931 | `r28/integration` |
| --- | --- | --- |
| `clinicalBehaviorDigest()` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` |
| `rxBehaviorDigest()` | `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca` | `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca` |

`clinicalBehaviorFiles()` has 13 entries and `rxBehaviorFiles()` 32, for **39 unique inputs**. `git diff --name-only 6f7f931 HEAD -- <those 39>` is empty, which confirms the developers' claim. Neither `lib/audit.js` nor `agent-home/mcp/*` is an input.

## Mutation checks

Each mutation was applied to a `git archive HEAD` copy, never committed, and run against the 10 round-28 test files (27 tests, listed in a file and run with `node --test $(cat file)`). Every copy was restored and `cmp`-checked against the worktree afterwards.

| Bug | Mutation | Result | Tests that went red |
| --- | --- | --- | --- |
| #299 | One shared map for both kinds (`const shared = windows(); trackers = { read: shared, mutation: shared }`) | **red**: 19 fail, 1 cancelled | all four #299 cap tests (unit, integration and e2e), plus the #249 regression set |
| #299 | Evict the oldest-touched key regardless of alert recency (`victim = recent.keys().next().value`) | **red**: 1 fail | `#299 unit AC2/AC3: evict the least recently alerting live window and preserve an at-threshold session` |
| #299 | Capacity eviction before the expiry sweep, so expiry isn't preferred | **red**: 1 fail | `#299 unit AC2/AC3: expiry wins before alert recency at the exact cutoff` |
| #300 | Key sessionless calls as `${kind}:${sessionId}` again | **red**: 5 fail | all five #300 tests (three unit, one integration, one e2e) |
| #302 | MCP server back to `createAudit({ sink })` defaults | **red**: 2 fail | both #302 e2e tests |
| #302 | Drop the idle sweep (`stopAuditSweep = () => {}`) | **red**: 1 fail | `#302 e2e AC1/AC2: the real MCP tracker applies its cap and empties while idle` |

Only the e2e test catches the dropped sweep, because the unit and integration tests exercise `startIdleSweep` directly. That's sufficient: the e2e drives the real `agent-home/mcp/server.js`.

## Points judged

**#302 reuse.** `agent-home/mcp/audit.js` is 14 lines: `createMcpAudit(env)` calls `auditTrackerSettings(env)` and `createAudit({ ...settings, sink })`, and `startIdleSweep` calls `audit.sweepTracker()`. No tracker logic is duplicated, so after the merge the MCP server gets #299's per-kind caps and #300's keying from the same implementation. The MCP server always passes its per-connection UUID `sessionId`, so #300's sessionless path doesn't apply there. The sweep is stopped in `endRunAndExit` (stdin end, SIGTERM, SIGINT) and `stopFenced`. It is created before the signal handlers are registered, so there is no temporal-dead-zone risk.

**#299.**
- **Per-call bound.** `sweep()` passes the unused budget to the second kind, so one call visits at most `sweepBatch` windows, plus one capacity victim taken in O(1) from the head of the `alerted` set or the `recent` map. The probe below measured a peak of 3 visits per call at 100,000 windows per kind, and 10 sweeps visited exactly 320 windows.
- **Minimum.** The range stays 1 to 1,000,000 and now applies per kind (AC1's second option). `VET_AUDIT_TRACKER_MAX_KEYS=0` is refused with `InvalidIntegerSetting: ... must be an integer from 1 to 1000000`. `.env.example` and `docs/devops/metrics.md` both say the cap is per kind and the gauge holds up to twice the cap.
- **Gauge.** `trackerStats()` sums the keys and stamps of both kinds. `lib/metrics.js` is unchanged, so the labels are still only `reason` = expired or capacity. No `kind` label was added.
- **Eviction policy.** Alerted windows are evicted before never-alerted ones, following the plan's wording. I checked whether this lets an active abuser hide: while it is below the threshold it isn't in `alerted`, so it is protected and still alerts. After an eviction it re-alerts every `threshold + 1` calls. That keeps detection, so it isn't a defect.
- **Rollback.** See V1.

**#300.**
- **Identity.** `windowIdentity` uses `session:<id>` for non-empty string sessions and `caller:<sha256>` for sessionless calls. It falls back to `anonymous` only when there is neither a source nor an actor ID.
- **Labels and logs.** The key is never logged or labelled. Alert lines carry the same `sessionId, ip, source, actor` fields as before, with `actor` projected by the existing `projectActor` allowlist.
- **Key length.** Sessionless keys are fixed-length (the longest in the probe was 76 characters). Session keys are bounded because `lib/turnLeases.js` refuses any session ID that doesn't match `^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$` before a turn starts.
- **Test preload.** `test/helpers/sessionlessTrackerPreload.js` redirects only `./lib/audit.js` imported from `server.js`, and only when it is loaded with `--import`, `NODE_ENV=test` is set, an IPC channel exists, and `argv[1]` is `server.js`. Nothing in production imports it, so it is inert. The #302 probe is gated the same way.
- **Routes.** `git diff r28/plan HEAD -- server.js lib/metrics.js` is empty, so no production route was changed, as the coordinator decided.

## Edge-case probes

A scratchpad script (`probes.mjs`) drove the real `createAudit` with a controlled clock.

| Bug | Probe | Observed | Assessment |
| --- | --- | --- | --- |
| #299 | Cap at its minimum (1), one session interleaving 25 reads and 25 mutations with the default thresholds | both kinds alert (25 alert lines), 2 keys, 0 capacity evictions | correct |
| #299 | A session at exactly the threshold (20 reads, no alert) when an eviction happens, with no alerted window | the oldest-touched window, the at-threshold one, is evicted, and its 21st read doesn't alert | expected by AC2: with no alerted window, the oldest touch goes |
| #299 | The same, but with an alerted window present | the alerted window is evicted, and the at-threshold session alerts on its next read | correct |
| #299 | Clock goes back 10 minutes | no throw. After the window, a sweep visits 1 and frees 0; all 100 keys are held until the clock catches up, then drain to 0 | V1 (low, predates this round) |
| #299 | 100,000 keys per kind, plus 1,000 more | 211 ms, about 78 MB of heap, 200,000 keys, 1,000 capacity evictions, at most 3 visits per call | correct and bounded |
| #300 | Actor with no ID (same source, different names) | pooled by source | documented in `clarify.md` |
| #300 | Numeric `actor.id` | treated as no ID | unreachable: `normalizeActor` only accepts string token IDs |
| #300 | Odd IDs (`"`, NUL, newline, emoji, `__proto__`, `a:b`, a space) | 7 separate windows, no cross-counting | correct: JSON serialisation can't be ambiguous |
| #300 | 10 KB actor ID, 10 KB source | fixed-length `caller:` key, no alert pooling | correct |
| #300 | 10 KB session ID passed straight to `createAudit` | 10,253-character key | unreachable in production: `turnLeases` caps session IDs at 128 characters first |
| #302 | SIGTERM, or stdin closing, during a sweep | `sweepTracker()` is synchronous and bounded (≤32 visits), so a signal or `end` event can't interleave with it. Both handlers call `stopAuditSweep()` before ending the run | correct by construction |
| #302 | `VET_AUDIT_WINDOW_MS=1` | exit 1 with one line, `<ISO time> VET_AUDIT_WINDOW_MS must be an integer from 100 to 86400000`, and no stack trace (asserted by the #302 e2e with a whole-stderr regex) | correct |
| #302 | Invalid setting (`VET_AUDIT_TRACKER_MAX_KEYS=abc`) | the same one-line diagnostic, exit 1 | correct |

## Findings

| ID | Severity | Bug | Evidence | Fixed here / to file | Proposed issue |
| --- | --- | --- | --- | --- | --- |
| V1 | Nit (low; predates #249) | #299 | After the wall clock goes back by R, every window touched before the rollback looks live until the clock catches up plus `windowMs`. The bounded sweep stops at the first of them, so expired later windows wait, and stale pre-rollback stamps still count toward thresholds. Probe: 100 keys held after a 10-minute rollback plus one window; 0 after catch-up. The #299 developer reported the same. Memory stays within the hard cap. | To file | **Tool anomaly tracker: use a monotonic clock so a wall-clock rollback can't delay eviction or count stale stamps.** AC1: the tracker's default `now` is monotonic (for example `performance.timeOrigin + performance.now()`), and the injected clock in tests is unchanged. AC2: a test rolls `Date.now` back by 10 minutes and shows that windows still expire after `windowMs` and that pre-rollback stamps don't count. AC3: unit, integration and e2e coverage. |
| V2 | Nit (docs) | #302 | `.env.example` and `docs/devops/metrics.md` described the `VET_AUDIT_*` settings and the sweep only for the web service. | **Fixed here** (two comment lines and one doc sentence; `test/envExample.test.js` and the other 6 files that read these docs pass, 39 of 39) | — |
| V3 | Nit (test robustness; predates this round) | — | `test/legacy-history-e2e.test.js` (`#21/#209 e2e (R-3)`) has no test timeout, and its `probe()` calls `fetch` with no signal. Across host deep sleep it hung the whole `npm test` for more than 1.5 h with an idle, listening `server.js` child. It passes 3 of 3 in isolation. | To file | **Test: legacy-history e2e can hang `npm test` because it has no timeout and unbounded fetches.** AC1: the test has a bounded `timeout`, and every `fetch` carries an `AbortSignal.timeout`. AC2: a stalled server makes the test fail with a named stage within the bound, and the child is killed. AC3: unit, integration and e2e coverage per the constitution (for example a stub server that never answers). |
| V4 | Nit (test environment; predates this round) | — | `#222 AC2/AC3/AC5/AC6 E2E (PostgreSQL)` in `test/patient-photos-e2e.test.js` forces `VET_PG_SSL=require` but doesn't document or check the TLS requirement. Against a default `postgres:16` it fails with `The server does not support SSL connections`. The storage-guard e2e at least names the requirement in its skip message. | To file | **Test: document and detect the TLS-enabled PostgreSQL fixture that the #222 and storage-guard e2e tests need.** AC1: the testing docs give the `postgres:16 -c ssl=on ...` fixture command. AC2: a fixture without TLS gives one clear diagnostic naming the requirement, not a driver stack. AC3: unit, integration and e2e coverage. |
| V5 | Flake (already filed) | — | #242 (HA-03 e2e shutdown `recordCount`) failed in all three clean full PostgreSQL runs (3d, 4 and 5), at load averages from about 6 to 80. It passed in isolation. | Existing #242 | Add this evidence to #242: 3 of 3 full runs on `2dab6fc`. |

### Environment notes (not code findings)

- **E1.** The first PostgreSQL container had TLS off, which the #222 and storage-guard e2e tests need (V4). It was recreated with `-c ssl=on -c ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem -c ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key`. CI's PostgreSQL service passes these tests.
- **E2.** From 19:30 to 20:40, `pmset -g log` shows the host in repeated Maintenance Sleep: about 85 s asleep every 95 s, then DarkWake. It stayed in deep sleep until 21:27. Every process froze for those intervals. That produced the roughly 84 s timeouts in runs 3a and 3b (strict-env #86, zod4 69 AC4, eval CLI e2e tests, PostgreSQL lease tests), the 82 s Docker VM clock skew that failed HA-02's database-time checks, and the 3c hang. From 3d on, every suite ran under `caffeinate -ims` with a `timeout` deadline, and the Docker VM clock matched the host at the start and end of each run.
- **E3.** In the `git archive HEAD` extract, `Story 4/5/6: actionlint accepts the GitHub Actions workflows` failed with `no project was found in any parent directories of "/repo"`. The containerized actionlint needs a `.git` directory, and an archive has none. After a `git init` in the extract (the worktree still unmounted), the pipeline file passed 3 of 3, and host `actionlint` passed on the worktree.
