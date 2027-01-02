# VetScribe development plan for round 30

**Base:** `origin/main` at `afb9b0f` (round 29 merged, PR #374)
**Scope:** three bug stories, in priority order
**Estimate:** 3 points
**Developers:** Codex, in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which handles all GitHub work.

This is the last of the three bug rounds (28, 29 and 30) requested on 2027-01-01. Bugs were chosen and excluded as in round 28: see `plan-dev-round-28.md`, "How the bugs were chosen". Rounds 26–27 (another session) and the other active sessions still own the excluded items.

| Order | Issue | Priority | Points | Working area | Developer |
| ---: | --- | --- | ---: | --- | --- |
| 1 | [#307](https://github.com/jbaker7989/VetManagementService/issues/307) The agent registry's start-up diagnostic reports only the first failure | P2 | 1 | `lib/agents/registry.js`: `loadAgentRegistry` error flow and `AgentRegistryError` | B |
| 2 | [#309](https://github.com/jbaker7989/VetManagementService/issues/309) The legacy import lock wait reports `STORAGE_BUSY` instead of `IMPORT_IN_PROGRESS` during a long SQLite write | P2 | 1 | `scripts/migrate-legacy-json.js` (`acquireImportLock`, line 78) and `lib/storage/sqliteAuthority.js` (`acquireLock` renewal, around lines 265–314) | A |
| 3 | [#310](https://github.com/jbaker7989/VetManagementService/issues/310) Legacy import fails when the backup directory can't be listed for the stale-staging sweep | P2 | 1 | `lib/storage/legacyImport.js` (`sweepStaleStaging`, line 241) and `scripts/migrate-legacy-json.js` (lines 102 and 123) | A, after #309 |

**#309 and #310 both edit `scripts/migrate-legacy-json.js`,** so one developer (A) does both on one branch, `r30/309-310-legacy-import`, in order. Each gets its own spec folder and its own commits. **#307 (B)** changes only the registry.

## Workflow and handoff

The workflow and worker rules are the same as rounds 28 and 29:

- **Prove the bug first** on `r30/plan`.
- **Spec Kit:** `spec.md` (the ACs verbatim, with IDs), a short `clarify.md`, `plan.md`, `tasks.md` and `converge.md`.
- **Test first:** a red commit before the fix, then `red.log` and `green.log`.
- **Targeted gates only:**
  - run your new and changed test files, plus the existing tests of the modules you touch;
  - use one throwaway PostgreSQL 16 container only if your own test needs one;
  - run the audit gate and `git diff --check r30/plan...HEAD`.
- **How to run commands:**
  - run them in the foreground, and don't sleep-poll;
  - run test file lists with plain commands, not zsh array expansion;
  - never `rm -rf` a variable path, and never `rm` inside `sh -c`. Use fresh `mktemp -d` directories under your scratchpad, and leave them there.
- **Commit** on your branch, with `Co-Authored-By: Codex <noreply@openai.com>`. Don't push, open PRs or edit issues. Report with `worker_done`.
- **Data and secrets:**
  - use synthetic data only;
  - never read `.env` or `agent-home/memory/*.json`;
  - make no paid calls and use no keys;
  - never commit secrets.
- **Tests and digests:**
  - don't weaken tests;
  - don't change behaviour-digest inputs. `lib/agents/registry.js` and the legacy import files aren't digest inputs, but confirm that against `clinicalBehaviorFiles` and the Rx list.
  - new PostgreSQL fixture pools use the tolerant error listener (#363).

## Item plans

### 1. #307 The agent registry's start-up diagnostic reports only the first failure (P2, 1 point; developer B)

**Problem.** `loadAgentRegistry` in `lib/agents/registry.js` throws the first `AgentRegistryError` it meets: `fail()` at line 95, and the throws at lines 100, 144, 149 and 154. An operator with several broken files or fields needs one restart per fix.

**Acceptance criteria (verbatim)**
- **AC1:** the diagnostic lists every failing file and reason, bounded and with no values, before exiting with code 1.
- **AC2:** a test with two malformed files gets both lines and exit 1.

**Approach**
- **Reproduce first.** Use two malformed synthetic `agent.json` files: one `invalid_json` and one `unknown_tool`. Start-up reports only the first.
- **Collect instead of throwing.** Gather every per-file failure into a list of `{ file, reason, at }`, in sorted directory order.
- **Keep failing fast where it matters.** A directory-level failure (`unreadable` on `agents/`, or `no_definitions`) still stops at once, because nothing after it can be checked.
- **One failure per file.** Within a single file, the first failing check per file is enough, unless a file-level list is cheap. Record the choice in `clarify.md`.
- **Throw one aggregate error.** An `AgentRegistryError` (or `AggregateAgentRegistryError`) carries the bounded list: at most, say, 20 entries, plus "and N more".
- **Print one line per failure** through #279's start-up path, in the existing format `Agent registry: agents/<id>/agent.json is invalid (<reason> at <path>); fix the file and restart`. Then exit with code 1. No stack trace, no `cause` and no values.
- **Keep the single-failure output byte for byte as today.** #279's and #306's tests must pass unchanged.
- **Cross-file checks** such as `duplicate_context` run only when every file loaded cleanly, or they are reported alongside. Record which.

**Tests**
- **Unit:**
  - collecting two or three failures across files;
  - the bound and the "N more" line;
  - a directory-level failure stopping early;
  - that one failure gives the same message as before;
  - that no value (a canary) appears.
- **Integration:** `loadAgentRegistry({ agentHome })` against a temporary synthetic home with two malformed files raises an error that lists both.
- **End-to-end:** spawn `node server.js`, and the MCP server, with that home. Each exits 1, with exactly two diagnostic lines, no stack trace and no canary.

### 2. #309 The legacy import lock wait reports `STORAGE_BUSY` instead of `IMPORT_IN_PROGRESS` during a long SQLite write (P2, 1 point; developer A)

**Problem.** While the first import holds its SQLite write transaction for longer than the 5 s busy timeout, an overlapping run's `acquireLock` write fails. The run then reports `failed (STORAGE_BUSY)` with exit 1, after 5.5 s. The documentation promises a wait followed by `IMPORT_IN_PROGRESS`, with exit 2.

A second problem shares the same queue. The holder's lease renewal (`sqliteAuthority.js`, `renew()` around line 284, on a heartbeat every `ttlMs/3`) can lapse while its own long write is running. A waiter could then take the lock early.

**Acceptance criteria (verbatim)**
- **AC1:** `acquireImportLock` treats a `STORAGE_BUSY` from `acquireLock` as "not yet acquired" and keeps waiting until the deadline, then refuses with `IMPORT_IN_PROGRESS` (exit 2).
- **AC2:** an integration test holds the first import's write transaction past the busy timeout (`beforeCommit`), and the second run gets `IMPORT_IN_PROGRESS` or `already_imported`, never `failed`.
- **AC3:** the SQLite lease renewal can't lapse while its own holder runs a write (for example, renew outside the shared queue, or a TTL longer than the busy timeout), with a unit test.

**Approach**
- **Reproduce first.** Use the existing `beforeCommit` hook to hold import 1's transaction for about 8 s. Import 2 reports `failed (STORAGE_BUSY)` with exit 1.
- **AC1.** In `acquireImportLock` (`scripts/migrate-legacy-json.js`, line 78), catch a `StorageError` whose code is `STORAGE_BUSY` from `acquireLock`, count it as "not yet", and keep waiting until `IMPORT_LOCK_WAIT_MS`. Every other error still propagates.
- **AC3.** Pick the simplest safe option and record it in `clarify.md`:
  - **(a)** Make the import lock's TTL longer than the busy timeout, plus a margin, so a renewal blocked behind its own holder's write can't let the lease expire. Check whether that changes #293's bounded 6 s wait and the "rerun after a kill" behaviour: a killed holder's lease would then last longer, so recompute the wait.
  - **(b)** Renew outside the shared queue.

  Option (b) touches the core SQLite authority, the shared port behaviour and the PostgreSQL parity. Prefer (a) unless it breaks #293's documented guarantees. If (b) is chosen, the storage contract suite must still pass for both adapters.
- **Update the docs** (`docs/devops/storage-authority.md`, `legacy-history-import.md`) to match.

**Tests**
- **Unit:** `acquireImportLock` with a fake authority that throws `STORAGE_BUSY` twice, then grants the lock: it succeeds. If it keeps throwing until the deadline, the run refuses with `IMPORT_IN_PROGRESS`. Any other error propagates. The renewal and TTL rule from AC3 has its own test.
- **Integration (AC2):** two real imports on SQLite, with the first transaction held past the busy timeout. The second gets `IMPORT_IN_PROGRESS` or `already_imported`, never `failed`. The lease isn't lost during the held write.
- **End-to-end:** two `npm run migrate:legacy-json` processes on SQLite, with a test-only hold seam that is inert outside tests. Check the exit codes and that the output has closed lines only.

### 3. #310 Legacy import fails when the backup directory can't be listed for the stale-staging sweep (P2, 1 point; developer A, after #309)

**Problem.** If `backups/` can't be listed (mode 0300), both the import and the dry run now fail with `failed (EACCES)` and exit 1. `main` imported and reported `would_import`. The cause is `sweepStaleStaging(backupDir, …)` (`lib/storage/legacyImport.js`, line 241; called at `scripts/migrate-legacy-json.js` lines 102 and 123), which #293 added. This is reachable only by changing host permissions.

**Acceptance criteria (verbatim)**
- **AC1:** if `sweepStaleStaging` can't list or `lstat` entries, the run reports a closed line (for example `could not check for stale staging directories`), with no path, and goes on with the dry run or import as before.
- **AC2:** integration tests with `backups/` at mode 0300, for a dry run and for an import.

**Approach**
- **Reproduce first:** `chmod 0300 backups/`. Show the dry run and the import both fail with `EACCES`.
- **Fix it.** Have `sweepStaleStaging` return `{ checked: false, reason: "unreadable" }` (a closed code) when `readdir` or `lstat` fails with `EACCES`, `EPERM` or `ENOENT`, instead of throwing. Other errors still throw.
  - The CLI prints `legacy import: could not check for stale staging directories`, with no path, and carries on.
  - The `--json` output gets a closed field.
  - Retention itself still needs a writable backup directory: if it later fails, that's the existing refusal.
- **Keep the report and removal rules from #293 and #295 unchanged.**

**Tests**
- **Unit:** the sweep with a stubbed `readdir` or `lstat` failure returns the closed result. Other errors still throw.
- **Integration (AC2):** a real `backups/` at mode 0300:
  - the dry run reports `would_import` plus the closed line;
  - the import reports `imported` plus the closed line.

  Skip when running as root, where mode bits don't apply, and say so.
- **End-to-end:** `npm run migrate:legacy-json` and `--dry-run` with `backups/` at 0300. Check the exit code, the closed line, and that no path appears.

## Conflicts and integration order

- **Integration order:** developer A's branch (#309, then #310), then #307.
- **Other sessions:**
  - Rounds 26–27: #284 (error-log registration) may touch how the start-up diagnostic is logged. #287's shared E2E launcher may change the test helpers that spawn `server.js`. #281's lint and format gate applies to new code if it lands first.
  - #328 (PR #358) already changed the legacy retention clean-up; build on it.
  - Whichever work merges second rebases onto the other.

## Independent validation (Claude)

Integrate `r30/integration` from `r30/plan` with `--no-ff` merges in the order above, then merge the latest `origin/main`.

**Environment:**
- wrap long runs in `caffeinate -ims` with a timeout;
- use a PostgreSQL fixture with TLS;
- run Docker AC checks in a `git archive HEAD` extract, after `git init`;
- follow the same shell rules as the developers.

**Run each suite once, with PostgreSQL run twice** (the second time under 8 busy loops):
- `npm ci`;
- `npm test`, without and then with PostgreSQL 16;
- `npm run test:storage-guard` with PostgreSQL;
- both eval replays, the browser suite, the Docker suite, and the archive suite with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the behaviour digests compared with `main`. No change is expected.
- **Also:** the storage contract suite for both adapters, if #309 changes `sqliteAuthority.js`.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #307: throw on the first failure;
- #309: rethrow `STORAGE_BUSY`, and separately go back to the old TTL or renewal behaviour;
- #310: make the sweep throw on `EACCES`.

**Edge cases to probe:**
- **#307:** 50 malformed files (the bound); a failure mix of directory level and file level; a `duplicate_context` check alongside file failures.
- **#309:** a holder killed during its long write (the rerun after the lease expires); PostgreSQL parity (advisory lock); a wait deadline exactly at the busy timeout.
- **#310:** `backups/` missing altogether; `EPERM`; `lstat` failing on a single entry; running as root.

**Deliverable:** `specs/round-30-validation/converge.md`, containing:
- the merge record;
- the commands and their counts;
- the digests;
- the mutation results;
- the findings, each with a proposed title and ACs.

## Delivery (coordinator)

The same as rounds 28 and 29:
1. Write the Results section.
2. Open a PR, wait for CI, and merge with a merge commit.
3. Close #307, #309 and #310 with evidence and ticked ACs.
4. File the findings.

## Results

_To be written after validation._
