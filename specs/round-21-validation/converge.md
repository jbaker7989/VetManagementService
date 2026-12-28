# Round 21 independent validation: #237, #250 and #265

**Validator:** Claude, independent of the three developers. **Branch:** `r21/integration` from `r21/plan` (`6f03e56`).
**Host:** macOS (Darwin 27.2), arm64, 10 cores, Node v24.20.0, npm 12.1.0.

**Verdicts:**
- **#237: accept.** The validation fix V1 is on this branch.
- **#250: accept.**
- **#265: accept.** F1 is confirmed and goes to #251.

## Merge record

Each branch was merged with `git merge --no-ff`, in plan order. There were no conflicts: the three working areas share no files.

| Order | Branch | Branch head | Merge commit |
| ---: | --- | --- | --- |
| 1 | `r21/237-overlapping-scrapes` | `5704875` | `2e23f4d` |
| 2 | `r21/250-legacy-retention-provenance` | `456a3f5` | `11c55eb` |
| 3 | `r21/265-eval-replay-load` | `e7a0814` | `94d0a25` |

The validator then added these commits:

| Commit | Change |
| --- | --- |
| `650301b` | `test: red tests for round 21 validation V1`: one unit, two integration (SQLite and PostgreSQL) and one end-to-end test, plus a binding-failure seam in `test/helpers/held-read-store.js`. |
| `4f9582c` | `fix:` for V1 in `lib/metrics.js` (see Findings). |
| This commit | This document and `evidence/gates.log`. |

## Commands and counts

**Environment:**
- **PostgreSQL:** a throwaway `postgres:16` (16.15) on a random `127.0.0.1` port, with a password from `openssl rand -hex 16`. The password was kept in a mode-600 scratch file outside the repository, never committed, and deleted at the end. TLS was enabled with CI's `ALTER SYSTEM` steps (`.github/workflows/ci.yml`). The container was removed afterwards.
- **Load:** 8 busy loops from `specs/265-eval-replay-load/evidence/load-profile.mjs`.
- **Output:** summary lines are in [evidence/gates.log](evidence/gates.log).

| # | Command | SHA | Tests | Pass | Fail | Skip | Result |
| ---: | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `npm ci` | `94d0a25` | | | | | Pass: 245 packages, 0 vulnerabilities |
| 2 | `npm test` (no `VET_PG_TEST_URL`) | `94d0a25` | 1904 | 1851 | 0 | 53 | Pass (121 s) |
| 3 | `VET_PG_TEST_URL=… npm test`, quiet (load average 9) | `94d0a25` | 2007 | 2007 | 0 | 0 | Pass (130 s) |
| 4 | `VET_PG_TEST_URL=… npm test`, with 8 busy loops (load average 11 rising to 28) | `94d0a25` | 2007 | 2007 | 0 | 0 | Pass (146 s). Case 29 took 47.7 s: #265's contention scenario. |
| 5 | `VET_PG_TEST_URL=… npm run test:storage-guard` | `94d0a25` | 2007 | 2007 | 0 | 0 | Pass (135 s). The storage write check passed (44016 records). |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | `94d0a25` | 36 cases | 36 | 0 | | PASS: capture 100.00%, safety 100.00% (14 s) |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | `94d0a25` | 24 cases | 24 | 0 | | PASS: every Rx count passed (1 s) |
| 8 | `QA_CHROME=… npm run test:browser` | `94d0a25` | 64 | 64 | 0 | 0 | Pass (20 s) |
| 9 | `npm run test:docker` | `94d0a25` | 30 | 30 | 0 | 0 | Pass (159 s) |
| 10 | `VET_PG_TEST_URL=… npm run test:archive` | `94d0a25` | 19 | 19 | 0 | 0 | Pass (21 s) |
| 11 | `node scripts/audit-gate.js` | `94d0a25`, this commit | | | | | PASS: no unallowlisted high or critical advisories |
| 12 | `git diff --check r21/plan...HEAD` | `94d0a25`, this commit | | | | | Clean |
| 13 | `actionlint` | `94d0a25` | | | | | Clean |
| 14 | `VET_PG_TEST_URL=… npm run test:storage-guard`, after V1 | `4f9582c` | 2011 | 2011 | 0 | 0 | Pass (136 s). The storage write check passed (43881 records). |
| 15 | `npm test` (no PostgreSQL), after V1 | `4f9582c` | 1907 | 1854 | 0 | 53 | Pass |

**Notes:**
- **Skips.** The 53 skips in runs 2 and 15 are the PostgreSQL-only tests.
- **Runs 14 and 15.** These reran the full suite after the V1 fix to `lib/metrics.js`. The four new V1 tests account for the extra tests (2011 = 2007 + 4).
- **Setup error.** Before run 3, one `npm test` ran against the container before TLS was on. It failed 2 of 2006, both in `Storage guard e2e (postgres)`, whose skip text asks for "a TLS-enabled PostgreSQL 16 fixture". The cause was the fixture, not the code: after CI's TLS steps were applied, runs 3 to 5 passed. It is not counted.
- **Reruns.** No suite needed a rerun for a filed flake.

## Behaviour digests

Both digests were computed with `clinicalBehaviorDigest()` (`lib/eval/clinicalReport.js`) and `rxBehaviorDigest()` (`lib/rx/behavior.js`). `main` was computed in a detached worktree. Neither digest changed, as expected: no digest input changed.

| Digest | `main` `d4f3256` | `94d0a25` and `4f9582c` |
| --- | --- | --- |
| Clinical | `de58dd649d457324f2c3511ccf1bc6ce6011b39e68b41039ff68ef3ff9183309` | same |
| Rx | `d647f34b4304670488684e7c0d3956ea098f71539adb4fcf669e56e9a2cbe3df` | same |

## Mutation checks

Each production change was reverted locally, without committing, and the story's test files were run. The files were restored with `git checkout` after each run.

| Bug | Mutation | Tests run | Result |
| --- | --- | --- | --- |
| #237 | Restore `if (inflight.has(source)) { up.set(source, 0); return null; }` | `test/metrics-overlap-*.test.js` (SQLite) | **Red, 6 of 9 fail:** 4 unit, the SQLite integration test and the e2e test (`approvals up`). The 3 that pass are the developer's AC2 guards (the one-query bound, and a held binding timing out), which held before the fix too. |
| #250 | Retain by copying the path: `handle.writeFile(await fs.readFile(entry.file))` | `test/legacy-retention-provenance-250-*.test.js` | **Red, 2 of 8 fail:** the unit test (`[]` against a four-byte replacement) and the integration changed-file test. The e2e test (the kill-and-rerun case) has no changed-file race, so it stays green. That is expected: AC3 asks for the changed-file case at integration level. |
| #250 | Drop the staged rename: write straight into `legacy-import-<suffix>` | same | **Red, 3 of 8 fail:** unit, integration and e2e, each on a partial `legacy-import-*` directory. |
| #265 | Restore the sequential 170 s `execFile` deadlines inside the 180 s test | `test/eval-replay.test.js`, `test/eval-replay-timing.test.js` | **Red, 1 of 14 fails:** `265 end-to-end: an exhausted replay budget …`. Unloaded, case 29 still passes (28.5 s). Under contention, the developer's reproduction on `r21/plan` shows the old code timing out with only `test timed out after 180000ms`. |
| #265 | Remove the process-group kill (kill only the CLI child, with no reap after exit) | `test/eval-replay-timing.test.js` | **Red, 2 of 9 fail:** the integration tests for a child past its deadline and for an aborted test. |
| V1 (this branch) | The red commit `650301b`, before the fix | `test/metrics-overlap-*.test.js`, PostgreSQL set | **Red, 4 of 15 fail:** unit, integration on SQLite and on PostgreSQL, and e2e (`refused scrape: vet_approval_queue_depth missing, not zero`). **Green after `4f9582c`:** 58 of 58 across all 13 metrics test files. See `evidence/v1-red.log` and `evidence/v1-green.log`. |

## AC review

| Bug | AC | Met | Unit | Integration | End-to-end |
| --- | --- | --- | --- | --- | --- |
| #237 | AC1: overlapping scrapes share the in-flight operation | Yes | decision table, own deadline, unmodified shared value | held binding read shared on SQLite and PostgreSQL | two simultaneous authenticated scrapes of a spawned server |
| #237 | AC2: slow or failing sources still time out, one query per source, binding required | Yes, after V1 | the one-query bound, map clean-up, shared binding failure, **V1** | held past both timeouts with one query, **V1** on SQLite and PostgreSQL | **V1** (no clinic configured; binding check fails for one scrape) |
| #237 | AC3: the three levels | Yes | | | |
| #250 | AC1: retained copies and ledger agree, or a clean failure | Yes | `[]` against `  []` by bytes and SHA-256; read-back mismatch | changed file; failed retention commits nothing (SQLite and PostgreSQL) | kill, rerun, ledger matches the only retained directory |
| #250 | AC2: a consistent retry; no source values in diagnostics | Yes | no visible directory mid-retention | retry after each failure and after SIGKILL | stdout and stderr carry no fixture values |
| #250 | AC3: the three levels | Yes | | | `npm run migrate:legacy-json` |
| #265 | AC1: the slow stage and stage timings | Yes | timing format, parser, opt-in | the real CLI's content-free timings | named stage in the budget failure |
| #265 | AC2: bounded, with actionable output | Yes | the derived budget | group kill, abort, non-zero exit, pass | exhausted budget, named, nothing left |
| #265 | AC3: the three levels | Yes | | | |
| #265 | AC4: normal and contention scenarios pass | Yes, at the plan's profile | | | **Quiet:** 28.5 s. **8 busy loops (run 4):** 47.7 s. **80 busy loops:** 154 s of 170 s. **160 busy loops:** fails as designed (F1). |

## Edge cases probed

Probe scripts were kept outside the repository. Synthetic fixtures only.

**#237** (`collectOperationalGauges` with a shared `inflight` map):
- **A shared query that rejects:** both scrapes report approvals, jobs and snapshots as 0. The map is empty afterwards.
- **One scrape times out while another waits on the same query:**
  - A (100 ms) reports 0 with no depth gauge.
  - B (300 ms) gets the shared result, depth 7.
  - One read per source, and the map is empty afterwards.
- **The map cleared mid-scrape:** a second scrape then starts its own queries; that is only possible by clearing the caller's map. The first scrape's settle handler does not remove the newer entries (the identity check works). The map is empty at the end.
- **The #192 credential gauges:** `collectCredentialExpiry` runs beside the collector in `server.js` and does not use `inflight`. Its unit, integration and e2e files pass in runs 3 to 5 and in the V1 green run.
- **A scrape whose binding fails while a verified scrape's clinic reads are in flight:** this reported `clinic_binding 0` with the clinic gauges. This is **V1**, fixed here.

**#250** (`migrate:legacy-json` on SQLite):
- **An empty source directory:** refused with `NO_SOURCE`.
- **A zero-byte `patients.json`:** refused with `LEGACY_INVALID`.
- **`[]`:** imports 0 records and retains the 2-byte file. That is valid.
- **The source deleted between the read and retention:** imported, and the retained SHA-256 values equal the read's.
- **A symlinked `patients.json` inside a symlinked source directory:** imported. The retained copy is a regular file.
- **A simulated full disk (ENOSPC on the second retained file):**
  - The CLI fails with the closed code `ENOSPC`.
  - No `legacy-import-*` or staging directory is left, and no patients are committed.
  - The retry imports and leaves one directory.
- **Two concurrent imports:** one is `imported` and the other `already_imported`. One retained directory, and #21 discovery reads only that.
- **An orphan `.legacy-import-staging-*` directory with a partial file, then the next run:** the next run imports. Discovery ignores the orphan, which stays (V5).
- **Found by reading the code:** an I/O error from the final `syncDirectory(backupDir)`, after the rename (V7).

**#265:**
- **A child killed by a signal:** reported as `was killed by SIGKILL after 24 ms; last stage: case 3/36`, and its TMPDIR is removed.
- **A grandchild that ignores SIGTERM and outlives a clean exit of the CLI:** reaped by the group kill after exit.
- **A child that exits 0 without writing its report:** `runReplay` resolves, and case 29 then fails on an unnamed `ENOENT` (V9). The real `scripts/eval.js` awaits its report write before setting exit 0, so this can't happen.
- **Temporary directories after a timeout:**
  - At 160 busy loops, no new `vetscribe-eval-*` directory was left and no worker survived. The 26 older directories in `$TMPDIR` all predate this validation.
  - The budget e2e test asserts an empty TMPDIR.
- **Linux CI timing:** in the last green CI run on `main` (`d4f3256`, ubuntu-26.04, the old sequential code), case 29 took 64.8 s of its 180 s, in a 284 s suite. The concurrent replays keep that margin or better.

## Developer findings, judged

| Developer finding | Judgement |
| --- | --- |
| **#265 F1** (important, for #251) | **Confirmed.** Case 29 alone at 8 × cores (80 busy loops, load average about 116) passed in 154 s of its 170 s budget; the developer measured 159 s. At 16 × cores (160 loops, load average about 211) it failed at 170.8 s with `Eval replay "first" exceeded its 170000 ms deadline after 170503 ms; last stage: case 21/36`. It was named and cleaned up, with no orphan worker and no new temp directory. This is input for #251; digest inputs were not changed. |
| **#265 F2** (nit) | **Half confirmed.** SIGTERM to `scripts/eval.js --replay` after 3 s exits 143 and leaves one `vetscribe-eval-*` directory in TMPDIR. On this run, the worker exited on its own within 3 s once its parent was gone. |
| **#265 F3** (nit) | **Agreed.** Process groups are POSIX-only, and CI and development are Linux and macOS. Not worth its own issue; it can go in V3. |
| **#250: the staging directory after a kill** (low) | **Confirmed as a nit (V5).** It is hidden, never discovered or reused, and holds only synthetic or operator-owned source bytes. |
| **#250: the parser `cause`** (low) | **Nit (V6).** It does not reach stdout, stderr or a durable record. Node's (V8 engine's) `JSON.parse` messages do quote source text (for example `Unexpected token 'B', "Bella Smith rabies" is not valid JSON`). But `migrate-legacy-json` prints only the closed outcome code (`SOURCE_INVALID`), never `message` or `cause`. The eval seed path (`lib/eval/seed.js`) surfaces only `Case execution failed`. Nothing writes the error to the audit log or the ledger, and `readLegacySource` has no other caller. Not fixed here. |
| **#237: stuck sources now wait a timeout per scrape** (nit) | **Agreed.** The bound is the same as the owning scrape's was. The default 2 s stays inside Prometheus's 10 s scrape timeout. |
| **#237: the e2e slows authority reads, not the binding** (nit) | **Agreed.** The binding is cached at startup with a configured clinic. The V1 e2e covers a binding check per scrape (no clinic configured). |

## Findings

| ID | Severity | Bug | Evidence | Status | Proposed issue title and ACs |
| --- | --- | --- | --- | --- | --- |
| V1 | **Important** | #237 | A shared in-flight query runs the closure of the scrape that started it. A scrape whose own binding check failed still called `measure()` for approvals, jobs and snapshots, found a verified scrape's read in flight, and reported its gauges next to `clinic_binding 0`. This breaks AC2 ("clinic binding remains required") and `collectOperationalGauges`' documented contract. In `server.js` it is reachable with no `VET_CLINIC_ID`, where every scrape checks the binding again: a transient failure of one scrape's binding read during another's held reads is enough. It is not a cross-clinic leak: a volume bound to another clinic fails binding for every scrape. Probe, then red at all three levels (`evidence/v1-red.log`). | **Fixed here** (`650301b` red, `4f9582c` green). Gated clinic sources are down at once for a scrape without a verified binding, as `archive` and `database` already were. Unit, integration (SQLite and PostgreSQL) and e2e tests pass; the full suite passes in runs 14 and 15. | n/a |
| V1-CI | Nit (test only) | #237 | PR #296 CI failed "237 integration AC2 (validation V1) (PostgreSQL)" with a raw 57P01. Cause: `postgresStore`'s per-test `fixture` pool in `test/metrics-overlap-integration.test.js` had no `error` listener. `pg-pool`'s `end()` resolves before the backend exits, so the after hook's `DROP DATABASE … WITH (FORCE)` can terminate the closing backend. The pool then re-emits that error, uncaught. All three PostgreSQL tests in the file share the helper and could fail this way. **Before:** 30/30 alone; 112/120 at 4 copies × 30 rounds under 16 busy loops, all 8 failures 57P01. **After:** 30/30 and 120/120. See `evidence/v1-ci-57p01.log`. | **Fixed here.** Red test, then the fix: the fixture pool gets the same `tolerant` listener as `pg-configured-metrics-integration.test.js`, which ignores errors only once the pool is ending. The AC2 assertions are unchanged. | n/a |
| V2 | Important, for round 22 | #265 (F1) | 154 s of 170 s at 80 busy loops; a named failure at 160 loops (see the table above). The remaining cost is the per-case `@earendil-works/pi-coding-agent` import through `lib/tools.js`, a digest input. | **Input for #251** | Add to #251, or file *"Eval replay workers reload the agent SDK for every case"*. **AC1:** per-case worker start-up falls by at least half (median `workerLoadMs` from `VET_EVAL_TIMINGS=1`) without changing `clinicalBehaviorDigest()`. **AC2:** case 29 passes at 16 × cores within its budget. **AC3:** unit, integration and end-to-end coverage. |
| V3 | Nit | #265 (F2, F3) | SIGTERM to the eval CLI leaves its `vetscribe-eval-*` temp directory (confirmed); the worker can outlive it briefly. On Windows the test runner kills only the CLI child. | To file | *"The eval CLI leaves its worker and temp directory behind on SIGTERM"*. **AC1:** on SIGTERM or SIGINT, `scripts/eval.js` kills its current worker and removes that case's temp directory before it exits non-zero. **AC2:** an integration test sends SIGTERM mid-replay and finds no worker and no `vetscribe-eval-*` directory. **AC3:** the Windows limitation is documented beside `runReplay`. |
| V4 | Nit | #237 | With several stuck sources, an overlapping scrape now waits up to one source timeout per phase. That is the same as the owning scrape. | Don't file. Optionally note in `docs/devops` that the Prometheus scrape timeout should exceed about 3 × `VET_METRICS_SOURCE_TIMEOUT_MS`. | n/a |
| V5 | Nit | #250 | A killed import leaves `.legacy-import-staging-*` in the backup directory, and the next run leaves it too (probe). It is never discovered or reused. | To file | *"Legacy import: report or sweep stale staging directories"*. **AC1:** `migrate:legacy-json` reports, with a count and no paths, any `.legacy-import-staging-*` directory older than a bound, or removes it when no import holds the authority's write lock. **AC2:** an integration test with an orphan staging directory. |
| V6 | Nit | #250 | `LEGACY_INVALID` keeps the JSON parser error, which quotes source text, as its `cause`. It does not reach stdout, stderr or a durable record today (see above). | To file, low priority | *"Legacy import errors keep parser text as their cause"*. **AC1:** `parseCollection` and `parseChanges` keep at most the parser's position, not its message. **AC2:** a unit test checks that `util.inspect` of the error carries no fixture value. |
| V7 | Nit | #250 | Suppose `syncDirectory(backupDir)` fails after the rename, here an EIO injected on that directory's fsync. Then `retainLegacySources` removes only the (already renamed) staging path. A complete, verified but uncommitted `legacy-import-*` directory is left, and #21 discovery reads it; the retry adds a second one. The bytes are correct, and it needs a host I/O fault. | To file | *"Legacy retention leaves its renamed directory when the final directory sync fails"*. **AC1:** any failure after the rename removes the renamed directory before the error propagates. **AC2:** a unit test injects a failing directory sync and finds no `legacy-import-*` directory. |
| V8 | Nit | #265 | A replay CLI that exits 0 without writing its report fails case 29 as an unnamed `ENOENT`. This can't happen with the real CLI. | Don't file | n/a |

## Remaining

- **Done on this branch:** the integration, every suite, the mutation checks and the V1 fix.
- **Coordinator:**
  - write the Results section of the plan;
  - open the PR and run CI;
  - close #237, #250 and #265;
  - file V3, V5, V6 and V7, and add V2 to #251.
