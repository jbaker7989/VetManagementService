# Round 30 independent validation: #309, #310 and #307

**Validator:** Claude (independent of the Codex developers). **Branch:** `r30/integration`. **Date:** 2027-01-01 (host time, EST).

## Verdict

| Bug | Verdict | Summary |
| --- | --- | --- |
| #309 | **Accept, with V1 fixed here** | `acquireImportLock` retries `STORAGE_BUSY` from SQLite readiness and from the lock claim until the 6 s deadline, then refuses `IMPORT_IN_PROGRESS` (exit 2). Every other error propagates. For AC3 the developer chose to refresh held leases inside each write transaction before `COMMIT`, not a longer TTL. That keeps the 5 s TTL, #293's bounded 6 s wait and the rerun-after-kill behaviour (probes below). The change made the full `npm test` red in two places (V1). Both are fixed here, test first. |
| #310 | **Accept, with V2 fixed here** | The sweep is advisory. On `EACCES` or `EPERM` it returns `{ checked: false, reason: "unreadable" }` and prints one closed line. After V2, a missing `backups/` is a complete, empty sweep with no line, and an entry that vanishes before `lstat` is skipped. A dry run at 0300 reports `would_import` plus the line. A rerun on an imported store reports `already_imported` plus the line. A fresh import refuses `BACKUP_DIR_UNUSABLE` (exit 2) before it stages or commits anything, with no path in the output and nothing left in `backups/`. The #295 and #328 fsync paths are unchanged. |
| #307 | **Accept** | Per-file failures are collected, one per file, in sorted order. The list is bounded at 20, plus `Agent registry: and N more`. Directory-level `unreadable` and `no_definitions` still stop at once. Cross-file checks (`duplicate_context`, `unknown_callee`) run only when every file passes its own checks (V6). A single failure throws the original error object, so #279's and #306's tests pass unchanged. `node server.js` and the MCP server each exit 1 with one line per failure. |

One important finding (V1), fixed here. V2 was also fixed here, at the coordinator's request. No blockers. The rest are nits to file (V3, V4, V6), one nit needing no action (V5), and one already-filed flake (V7, #327).

## Merge record

| Step | Command | Result |
| --- | --- | --- |
| Base | `git checkout -b r30/integration r30/plan` | `6db284e` |
| 1 | `git merge --no-ff r30/309-310-legacy-import` (`c774c21`: #309, then #310) | `bd6b7c0`, clean |
| 2 | `git merge --no-ff r30/307-registry-all-failures` (`3492af9`) | `16ba725`, clean |
| 3 | `git fetch origin && git merge --no-ff origin/main` | `origin/main` was still `afb9b0f`, the plan's base: "Already up to date". **No conflicts.** |
| 4 | V1 red test and inventory update | `2c47607` |
| 5 | V1 fix | `3e6053e` |
| 6 | Validation report | `78cff1b` |
| 7 | V2 red tests, with the #293, #295 and #328 expectations restored and the #309 e2e holder output updated | `57589ad` |
| 8 | V2 fix | `2307383` |

The first no-PostgreSQL `npm test` ran on `16ba725` and found V1. Every other suite ran on `3e6053e`. After the V2 fix, the legacy-import test files and the no-PostgreSQL `npm test` ran again on `2307383` (rows 14 and 15). V2 changes only `sweepStaleStaging`, its tests and the docs.

## Commands and counts

Node v24.20.0 on macOS, with 10 CPUs. PostgreSQL was a throwaway `postgres:16` (16.15) container, `r30-validate-pg`, on random port `127.0.0.1:53413`. Its password came from `openssl rand -hex 16` and was kept only in the scratchpad. TLS was on: `-c ssl=on -c ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem -c ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key`, as in round 28. `VET_PG_TEST_URL` and `VET_PG_TEST_CONTAINER` were both set. The container clock matched the host, and the container was removed afterwards. Every long run used `caffeinate -ims timeout <s>`.

| # | Command | SHA | Result | tests / pass / fail / cancelled / skipped | Time |
| --- | --- | --- | --- | --- | --- |
| 1 | `npm ci` | 16ba725 | pass | — | 3 s |
| 2 | `caffeinate -ims timeout 1800 npm test` (no PostgreSQL) | 16ba725 | **fail: 2 (V1)** | 2455 / 2323 / 2 / 0 / 130 | 229 s |
| 2′ | the same after the V1 fix | 3e6053e | **pass** | 2456 / 2326 / 0 / 0 / 130 | 241 s |
| 3 | the same with PostgreSQL + TLS, **run 1** | 3e6053e | 1 flake (V7, #327) | 2572 / 2570 / 1 / 0 / 1 | 276 s |
| 3′ | rerun: `node --test test/ha04-replica-chat-integration.test.js` with PostgreSQL | 3e6053e | pass | 6 / 6 / 0 / 0 / 0 | — |
| 4 | the same, **run 2 under 8 busy loops** (`node -e 'for(;;){}'` ×8; load average 60 at the end) | 3e6053e | **pass** | 2572 / 2571 / 0 / 0 / 1 | 312 s |
| 5 | `npm run test:storage-guard` with PostgreSQL | 3e6053e | **pass**; storage write check passed (250,521 records) | 2572 / 2571 / 0 / 0 / 1 | 269 s |
| 6 | `VET_EVAL_API_KEY='' npm run test:eval -- --replay` | 3e6053e | **pass** | 36 cases, capture 100 %, safety 100 % | — |
| 7 | `VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay` | 3e6053e | **pass** | 24 cases, citation fidelity 24/24 | — |
| 8 | `QA_CHROME=".../Google Chrome" npm run test:browser` | 3e6053e | **pass** | 71 / 71 / 0 / 0 / 0 | 31 s |
| 9 | `npm run test:docker` in a `git archive HEAD` extract, with `git init`, a snapshot commit and its own `npm ci` | 3e6053e | **pass** | 33 / 33 / 0 / 0 / 0 | 251 s |
| 10 | `npm run test:archive` with PostgreSQL | 3e6053e | **pass** | 19 / 19 / 0 / 0 / 0 | 20 s |
| 11 | `node scripts/audit-gate.js` | 3e6053e | **pass** | no unallowlisted high or critical advisories | — |
| 12 | `git diff --check r30/plan...HEAD` | 3e6053e | **pass** | no output | — |
| 13 | `actionlint` (1.7.12) | 3e6053e | **pass** | no output | — |
| 14 | `caffeinate -ims timeout 900 node --test` on the 27 legacy-import files (`import-lock-busy-wait-309-*`, `legacy-history-*`, `legacy-json-import-*`, `legacy-parser-cause-294-*`, `legacy-retention-cleanup-sync-328-*`, `legacy-retention-provenance-250-*`, `legacy-retention-rename-cleanup-295-*`, `legacy-stale-staging-293-*`, `unreadable-backup-sweep-310-*`) | **2307383** | **pass** | 113 / 110 / 0 / 0 / 3 (PostgreSQL skips) | 10 s |
| 15 | `caffeinate -ims timeout 1800 npm test` (no PostgreSQL) | **2307383** | **pass** | 2459 / 2329 / 0 / 0 / 130 | 226 s |

**Storage contract suite, both adapters.** `lib/storage/sqliteAuthority.js` changed, so the contract suite counts. `test/storage-contract.test.js` and `test/storage-contract/*` ran with both adapters in runs 3, 4 and 5 and passed every time. The SQLite half also passed in runs 2′ and in the V1 green log.

The skipped test in the PostgreSQL runs is the opt-in `251 end-to-end: case 29 passes under the documented load profile`, which needs `VET_EVAL_LOAD_LOOPS`.

**#251 under load:** `29 end-to-end: CLI replays every golden case` took 47.0 s in run 1 and 39.3 s under the 8 busy loops. `251 end-to-end: the replay CLI uses spare workers forked ahead of their cases` took 19.1 s and 17.9 s. That is in line with rounds 28 and 29 (34–38 s), far below the 180 s outer timeout in #251's original report.

### Extra platform runs

| Command | Result |
| --- | --- |
| `node:24-slim` (Linux). The three #310 test files and the #310 probe, as user `node` | 15 / 15 pass. A fresh import at 0300 refuses `BACKUP_DIR_UNUSABLE` and leaves `backups/` empty. |
| The same, as root | 10 pass, and the 5 mode-bit tests skip with `root bypasses directory read permissions`. A real fresh import at 0300 as root reports `imported`, because the mode bits don't apply. |
| PostgreSQL parity probe (scratchpad `node:test` file using the repo's tolerant `throwawayPostgres` fixture) | 2 / 2 pass. See the #309 and #310 probes. |

## Behaviour digests

| | `main` 6f7f931 | `r30/integration` 3e6053e |
| --- | --- | --- |
| `clinicalBehaviorDigest()` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` | `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` |
| `rxBehaviorDigest()` | `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca` | `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca` |

The two file lists have 39 unique inputs. `git diff --name-only 6f7f931 HEAD -- <those 39>` is empty. None of `lib/store.js`, `lib/storage/sqliteAuthority.js`, `lib/storage/legacyImport.js`, `lib/legacyJsonImport.js`, `scripts/migrate-legacy-json.js` or `lib/agents/registry.js` is an input.

## Mutation checks

Each mutation was applied to its own `git archive HEAD` copy in the scratchpad and never committed.

| Bug | Mutation | Result | Tests that went red |
| --- | --- | --- | --- |
| #309 | Rethrow `STORAGE_BUSY` in `acquireImportLock` (`throw error` for every error) | **red**: 4 of 7 | unit AC1 (busy twice, then the lock; persistent busy until the deadline), **integration AC2**, **e2e AC1/AC2** |
| #309 | Old readiness flow: `checkReady()` before the wait, with the default 5 s setup busy timeout | **red**: 2 of 7 | **integration AC2** and **e2e AC1/AC2** (the reproduced `failed (STORAGE_BUSY)`) |
| #309 | Old renewal: drop the pre-commit lease refresh (run on `16ba725`, and again on `3e6053e`) | **red**: 3 of 7 (and 3 of 15 on 3e6053e) | unit AC3 (commit and rollback), **integration AC2/AC3** (the fence is live right after the held commit). The e2e stays green (V5). |
| V1 | Refresh regardless of the write's own lease change (the developer's behaviour) | **red**: 2 | the new `#309 V1 unit AC3` and the existing `#140 unit: the SQLite lock is a fenced lease…` |
| #310 | The sweep throws on `EACCES` (only `EPERM` and `ENOENT` stay advisory) | **red**: 7 of 15 | unit `readdir EACCES` and `lstat EACCES`, all 3 **integration** (0300 dry run, rerun and fresh refusal), both mode-0300 **e2e** tests |
| #307 | Throw on the first failure (`throw error` in `collect`) | **red**: 9 of 33 | unit (2, 20 and 50 entries, with the bound), integration (two malformed files; cross-file after local checks), **e2e** (HTTP and MCP each print two lines) |

## Points judged

**#309 AC1.** `acquireImportLock(authority, waitMs, checkReady)` uses `performance.now()` for its deadline.
- It catches only a `StorageError` with code `STORAGE_BUSY`. An unavailable store or any other error propagates on the first attempt (unit test).
- It tries at least once, even with `waitMs` 0, and never sleeps past the deadline.
- The clarify found that the round-24 reproduction actually failed in *readiness*, before `acquireLock`. On SQLite the CLI now opens the store with `waitForSetup: false`: no busy handler for open, schema, the migration write, the projection and `probeWrite`. It runs `checkReady` inside the same retry loop, so readiness and the claim share the 6 s budget. The server and every other caller keep `waitForSetup = true`. After setup, `beginWrite` restores the 5 s busy timeout on the connection, so the import's own write keeps its normal timeout.

**#309 AC3: the choice.** The developer chose neither a longer TTL nor a separate renewal connection. Instead, `runWrite` refreshes each held fenced lease inside the current write transaction, before `COMMIT`. If the work fails, a `SAVEPOINT` rolls the work back and commits only the refresh. This is sound:
- While a process holds SQLite's writer lock, no other process can claim an expired lease, because a claim is a write.
- Refreshing before the writer lock is given up closes the window between a long commit and the next heartbeat. That window is the lapse AC3 names.
- The TTL stays at 5 s, so a killed holder's lease still lapses within 5 s, and the 6 s wait still outlasts it (probes below).
- PostgreSQL is untouched: its advisory lock is a session lock, with no renewal.

**V1.** The refresh also overwrote a change the write itself made to its own lease row. That broke `#140 unit: the SQLite lock is a fenced lease…`, which expires a lease with an in-process write. `test/storage-completeness.test.js` also failed, because the reviewed inventory still named `held` as a `Set`. Both fixes are on this branch:
- each write now snapshots its held leases at `BEGIN`, and refreshes only the rows its work left unchanged;
- the inventory entry names the `Map`.

No production code outside the lease module writes `exclusive-lock` rows (checked by `grep putLease`), so the overwrite was reachable only in-process. It still made `npm test` red, which blocks the round.

**The developer's low finding: a lapse during a long read.** Confirmed in principle, and it is low. A read in the holder's own authority queue that lasts longer than the 5 s TTL delays the heartbeat, and another process can claim the lease. In the import, the long phases are file copies (retention) and the write transaction. The file copies run outside the queue, and the write transaction is now covered. The holder's reads are short. Even if the lease is lost:
- the import decision is made again inside the write transaction, so the result is still one `imported` and the rest `already_imported`;
- the sweep removes only directories older than 1 h.

The old source comment documented this early-waiter case, and the rewritten comment dropped it (V4).

**#310.** `checkRetentionDirectory` runs after `mkdir` and before staging. It opens the backup directory read-only and closes it. Access denied becomes the refusal, and "sync not supported" (`EISDIR`, `EINVAL`, `EBADF`, and denied on Windows) passes, as `syncDirectory` does. `syncDirectory`, `cleanupLegacyRetention` and the #295 and #328 ordering are byte-for-byte the same logic: the helper was only extracted. The #295 and #328 e2e tests pass. Their only edit is the extra notice line that V2 adds.

**#307.**
- `AggregateAgentRegistryError` extends `AgentRegistryError`, so `loadProcessRegistry` keeps the same `exitCode` and class check. It logs each line separately.
- With exactly one failure, the original error object is thrown, so #279's one-line format and #306's `outside_home` output stay byte for byte the same. The 20 existing #279 and #306 tests pass without edits.
- `no_definitions` is now checked on an empty `readdir` instead of after the loop. That is the same outcome, because a non-empty directory with no definitions always produced a per-entry failure first.

## Edge-case probes

Scratchpad scripts drove the real CLI, `migrateLegacyJson`, `sweepStaleStaging` and `loadAgentRegistry` on synthetic data.

**#309 (SQLite, on 3e6053e):**

| Probe | Observed |
| --- | --- |
| Holder `SIGKILL`ed 1.5 s into its held `COMMIT` (the test hold seam), then an immediate CLI rerun | `imported`, exit 0, after 3.58 s: the rerun waits out the last committed heartbeat. A second rerun is `already_imported`. The killed attempt's published copy stays, as #295's runbook documents: 2 `legacy-import-*` directories. |
| Holder `SIGKILL`ed straight after its lock claim (fresh 5 s lease), then an immediate CLI rerun | `imported` after **5.14 s**, inside the 6 s wait (#293's guarantee) |
| `lockWaitMs: 0` during an 8 s held write | `IMPORT_IN_PROGRESS` at 0.00 s |
| `lockWaitMs: 5000` (**exactly the busy timeout**) during an 8 s held write | `IMPORT_IN_PROGRESS` at 5.00 s, not `failed` |
| `lockWaitMs: 9000` during an 8 s held write | `already_imported` at 8.10 s |
| **PostgreSQL parity**: a contender during an 8 s held PostgreSQL import write | `already_imported` (never `failed`), but only after **8.03 s**. `checkReady` blocks for the holder's whole transaction, and the advisory-lock claim itself takes 2 ms. It is the same on `r30/plan` (V3). |

**#310:**

| Probe | Observed |
| --- | --- |
| `backups/` missing altogether: sweep, dry run, import | On 3e6053e: `{ checked: false, reason: "unreadable" }` and the notice on all three (V2). **After the V2 fix:** `{ found: 0, removed: 0 }` and no notice. The import succeeds and creates `backups/`. |
| `lstat` `ENOENT` on one of two stale entries (`remove: true`) | On 3e6053e the whole scan became `checked: false` and neither entry was removed (V2). **After the V2 fix**, the vanished entry is skipped and the other is swept (`found: 1, removed: 1`), as before #310. |
| `lstat` `EPERM`; `readdir` `EPERM` (injected) | `checked: false` |
| `backups` is a regular file (`ENOTDIR`) | the sweep throws, and the import fails closed. Unchanged. |
| Mode 0300, fresh import (macOS and Linux as `node`) | `BACKUP_DIR_UNUSABLE` with the notice, `backups/` empty, no legacy data committed. Restoring 0700 allows a clean import. |
| Mode 0500 or 0100, fresh import | `failed (EACCES)`, exit 1, from the existing `checkReady` writability gate. This predates the round and is outside #310's 0300 case. |
| Running as root (Linux) | the mode-bit tests skip with a reason. A real 0300 import succeeds. |
| PostgreSQL, mode 0300 | dry run `would_import` plus the notice; fresh import `BACKUP_DIR_UNUSABLE` with 0 records; after chmod, `imported`; a later 0300 rerun `already_imported` plus the notice |

**#307** (real files):

| Probe | Observed |
| --- | --- |
| 50 real malformed `agent.json` files | 20 lines plus `Agent registry: and 30 more`, with no canary |
| 21 files; exactly 20 files | 20 plus `and 1 more`; 20 lines and no trailer |
| Mixed: `invalid_json`, `schema`, `unknown_tool`, `id_mismatch` and a stray file | 5 lines, sorted, one per entry |
| `agents/` unreadable (mode 000) with malformed files inside | 1 line, `agents … (unreadable)`: stops at once |
| Empty `agents/`; only a stray file | `no_definitions`; `unexpected_entry`. Both the same as before. |
| Two files share `toolContexts.chat`, plus one malformed file | **only** the `invalid_json` line. The duplicate shows up after the next restart (V6). |
| Three files share a context | 2 `duplicate_context` lines (the second and third files) |
| `callees` naming a malformed file | only the malformed file's line, with no secondary `unknown_callee` |

## Findings

| ID | Severity | Bug | Evidence | Fixed here / to file | Proposed issue |
| --- | --- | --- | --- | --- | --- |
| V1 | **Important** | #309 | The pre-commit refresh in `runWrite` extended every held lease after the write's own work, overwriting an expiry or other change that work made to the lease row. The full `npm test` on `16ba725` failed `#140 unit: the SQLite lock is a fenced lease, taken over only after it expires` (`test/snapshots-archive-db-unit.test.js:122`, "an expired lease can be taken over"). It also failed `storage-completeness` AC2, because the unreviewed `held:Map` replaced the reviewed `held:Set`. The developer ran targeted gates only. | **Fixed here**: red `2c47607`, fix `3e6053e`. Each write snapshots its held leases at `BEGIN` and refreshes only unchanged rows. New test `#309 V1 unit AC3` plus the unchanged #140 test. The inventory entry now names the `Map`. Evidence: `evidence/v1-red.log`, `evidence/v1-green.log`; both mutation directions go red. | — |
| V2 | Nit (UX) | #310 | Treating `ENOENT` on `readdir` as "could not check" made **every import into a data directory without `backups/`** print `legacy import: could not check for stale staging directories`. That is the normal first cutover into a fresh data dir, and the #309 e2e holder's success output ended with it. The #293 unit, #295 e2e and #328 e2e expectations had been edited to expect the notice. Separately, an entry that vanished between `readdir` and `lstat` (for example a dry run racing a lock holder's removal) abandoned the whole sweep, where before it was skipped. No data effect. The coordinator corrected the earlier instruction that had put `ENOENT` in the "could not check" list. | **Fixed here**: red `57589ad`, fix `2307383`. `ENOENT` on `backups/` now returns `{ found: 0, removed: 0, minAgeMs }` with no notice. `ENOENT` on one entry skips it. `EACCES` and `EPERM` on the listing or on one entry still give the closed notice, so the 0300 behaviour is unchanged. Tests: `#310` unit (`readdir` and `lstat` `ENOENT` are a complete empty sweep, and a vanished entry is skipped while another is removed); two `#310 V2` integration tests (a missing `backups/` for a dry run and a fresh import; a real staging directory removed between `readdir` and `lstat`); `#310 V2 e2e` (no notice on a dry run and an import without `backups/`). Restored to their `r30/plan` form: `test/legacy-stale-staging-293-unit.test.js`, `test/legacy-retention-rename-cleanup-295-e2e.test.js`, `test/legacy-retention-cleanup-sync-328-e2e.test.js`. Updated: `test/import-lock-busy-wait-309-e2e.test.js`, `test/unreadable-backup-sweep-310-{unit,integration,e2e}.test.js`, `lib/storage/legacyImport.js`, `docs/devops/storage-authority.md`. Evidence: `evidence/v2-red.log` (11 fail of 27), `evidence/v2-green.log` (113 / 110 / 0 / 3 skipped). | — |
| V3 | Nit (predates this round) | #309-adjacent (PostgreSQL) | On PostgreSQL, `store.checkReady()` waits for the holder's open import transaction. With the holder's write held for 8 s, the contender took 8.03 s, not 6 s, then correctly reported `already_imported`. The advisory-lock claim took 2 ms. The same happens on `r30/plan`. The docs promise a wait of up to 6 s. | **To file** | **Legacy import on PostgreSQL: bound the readiness check by the import lock wait.** AC1: find which readiness statement waits on the holder's transaction (a row lock, or the probe write), and bound it by `IMPORT_LOCK_WAIT_MS` (for example with `lock_timeout` or by checking readiness after the claim). AC2: a contender during a held PostgreSQL import write ends within 6 s plus a margin, with `IMPORT_IN_PROGRESS` or `already_imported`, never `failed`. AC3: unit, integration (PostgreSQL) and e2e coverage. |
| V4 | Nit (the developer's low finding; docs) | #309 | A read in the holder's own SQLite queue longer than the 5 s TTL can still let another process claim the lease (the developer's probe: fence 2 taken during a 1.15 s read with a 1 s TTL). It is safe for the import (see "Points judged"). The rewritten comment in `scripts/migrate-legacy-json.js` no longer mentions the early-waiter case, and `docs/devops/storage-authority.md` doesn't either. | **To file** (low) | **SQLite fenced lease: document, or close, the lapse during a long read in the holder's queue.** AC1: the storage-authority docs and the import comment state that a holder's read longer than the TTL can lose the lease, and what stays safe. AC2 (optional): renew from outside the shared queue, or refresh at the end of long reads, with a unit test showing the fence survives a read longer than the TTL. AC3: unit, integration and e2e coverage per the constitution. |
| V5 | Nit (coverage) | #309 | The renewal mutation turns the unit and integration tests red but not the e2e. The e2e hold (9 s) outlasts the contender's 6 s wait, so the post-commit window is never raced. AC3 requires only a unit test. | No action | — |
| V6 | Nit (documented choice) | #307 | Cross-file checks are skipped whenever any file fails, so a `duplicate_context` is reported only after the file failures are fixed and the process restarts. Removing a failed definition can never create a duplicate context, so the duplicate check could run alongside the file failures. Only `unknown_callee` can be a secondary error. The round plan allowed either choice, and `clarify.md` records it. | **To file** (low) | **Agent registry: report `duplicate_context` alongside per-file failures.** AC1: duplicate tool contexts among locally valid files are listed in the same diagnostic as the file failures, within the same bound. AC2: an `unknown_callee` naming a failed definition is still suppressed. AC3: single-failure output stays byte for byte the same. AC4: unit, integration and e2e coverage. |
| V7 | Flake (already filed) | — | #327: in PostgreSQL run 1 (unloaded), `HA-04 integration (PostgreSQL): two authority clients…` failed at `test/ha04-replica-chat-integration.test.js:84`, the read right after a transcript written with `retentionMs: 200`, returned `null`. It passed on an isolated rerun, in run 2 under 8 busy loops, and in the storage-guard run. It uses the PostgreSQL authority, which this round doesn't touch. | Existing #327 | Add this evidence to #327: 1 of 3 full PostgreSQL runs, and an unloaded one. The failing assertion is the 200 ms retention read, which has no timing margin. |

Past the merges, the only commits are the V1 red test and fix, this report, and the V2 red tests and fix.
