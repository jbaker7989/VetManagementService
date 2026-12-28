# VetScribe development plan for round 25

**Base:** `origin/main` at `08ca72e` (round 24 merged, PR #315; round 20 merged, PR #320)
**Scope:** three bug stories, in priority order
**Estimate:** 5 points
**Developers:** Claude, one per bug, in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which handles all GitHub work.

## How the bugs were chosen

These are the next open bugs by priority. The clinic owner chose on 2026-12-28 to leave the other session's work alone. Its rounds 17 and 18 look stalled, with branches unchanged for 18 hours to 2 days, never pushed and with no PR open. Those P0 and P1 bugs are still excluded: #254 to #259, #261, the browser virtual-time cluster, #241 to #243 and #248.

Also excluded:
- #68 and #39, which need paid live evaluations;
- #317, which needs paid re-recordings;
- #274 and #278, which change the behaviour digests.

The next three P2 bugs, in issue order, are #295, #297 and #298.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#295](https://github.com/jbaker7989/VetManagementService/issues/295) Legacy retention leaves its renamed directory when the final directory sync fails | P2 | 1 | `lib/storage/legacyImport.js` (`retainLegacySources`, around lines 183–186) |
| 2 | [#297](https://github.com/jbaker7989/VetManagementService/issues/297) Eval case workers pay the full agent SDK start-up for every replay case | P2 | 3 | `lib/eval/worker.js`, `lib/eval/workerPool.js`, `lib/eval/runner.js` |
| 3 | [#298](https://github.com/jbaker7989/VetManagementService/issues/298) Document eval pre-warm memory and pick a default for small runners | P2 | 1 | `lib/eval/workerPool.js` (`DEFAULT_PREWARM`, `prewarmDepth`), `docs/devops/eval-suite.md` |

**#297 and #298 both touch `lib/eval/workerPool.js`.** #298 owns `DEFAULT_PREWARM` and `prewarmDepth()`, plus the memory documentation. #297 owns worker start-up, meaning what a worker loads and how. Each must stay inside its own functions. #297 must re-measure memory after its change and state the per-worker figure, so that #298's documented numbers stay true. The validator reconciles them.

## Workflow and handoff

This is the same as rounds 21 to 24:
- **Prove the bug first** on `r25/plan`.
- **Spec Kit artifacts:**
  - `spec.md`, with the ACs verbatim and given IDs;
  - a short `clarify.md`;
  - `plan.md` and `tasks.md`;
  - `converge.md`.
- **Test first:** a red commit before any fix, with `red.log` and `green.log`.
- **Targeted gates only:**
  - new and changed tests, plus the existing tests of the modules you touch;
  - the audit gate and `git diff --check r25/plan...HEAD`.

  Run commands in the foreground, and don't sleep-poll.
- **Shell rule:** run file lists with plain commands, not zsh array expansion. Write the list to a file, then run `node --test $(cat file)`.
- **Commit** on `r25/<issue>-<slug>`, with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push, open PRs or edit issues.
- **Report** with `worker_done`.

The rules for workers are the same as before:
- use synthetic data only;
- never read `.env` or `agent-home/memory/*.json`;
- make no paid calls and use no keys;
- never commit secrets;
- don't weaken tests;
- **don't change behaviour-digest inputs.** These include `lib/tools.js`, `lib/modelViews.js`, `lib/modelDataInventory.js`, `lib/modelPrivacy.js`, `lib/intake.js`, `lib/localProposalFields.js`, `lib/rxAgent.js`, `lib/rx/`, prompts, skills and `agent-home/settings.json`. Check `clinicalBehaviorFiles` and the Rx list;
- new PostgreSQL fixture pools use the tolerant error-listener pattern.

## Item plans

### 1. #295 Legacy retention leaves its renamed directory when the final directory sync fails (P2, 1 point)

**Problem.** In `retainLegacySources`, around lines 183–186, the code calls `syncDirectory(staging)`, then `fs.rename(staging, directory)`, then `syncDirectory(backupDir)`.

If the last sync fails (for example with EIO), the catch removes only the staging path, which no longer exists after the rename. A complete, verified but uncommitted `legacy-import-*` directory is left behind, and #21 history discovery reads it. A retry adds a second one.

**Acceptance criteria (verbatim)**
- **AC1:** any failure after the rename removes the renamed directory before the error propagates.
- **AC2:** a unit test injects a failing directory sync and finds no `legacy-import-*` directory.

**Approach**
- **Reproduce first.** Use a seam that makes `syncDirectory(backupDir)` throw EIO after the rename. Show the leftover `legacy-import-*` directory, and show that a retry creates a second one.
- **Fix.** Track the phase:
  - before the rename, remove `staging`;
  - after it, remove `directory`.

  Then rethrow the original error. A failure in the clean-up must not hide the original error. Record the clean-up failure separately, with no path.
- **Keep #293's lock and sweep, and #250's staging, unchanged.**

**Tests**
- **Unit:** the failing sync after the rename leaves no `legacy-import-*` and no staging directory, and the original error propagates. A failing sync before the rename behaves as before.
- **Integration:** a real temporary backup directory with the injected EIO.
  - Nothing is committed: no records and no success audit event.
  - History discovery finds no retained source.
  - A retry succeeds with exactly one directory.
- **End-to-end:** if a test-only fault injection exists or is added safely, run `migrate:legacy-json` with it and check the exit code and that no directory is left. Otherwise, justify the integration test as the e2e level in `clarify.md`.

### 2. #297 Eval case workers pay the full agent SDK start-up for every replay case (P2, 3 points)

**Problem (round 22 V2).** #251's pre-warming hides each case worker's start-up time but doesn't reduce it. The median `workerBootMs` is 391 ms quiet and 602 ms under contention. Under a CPU quota (`docker --cpus=4`), case 29 at 64 busy loops still misses its 170-second budget.

Most of a worker's start-up is spent resolving and linking about 2,339 modules, many of them `@earendil-works/pi-coding-agent`, reached through `lib/tools.js`. That file is a digest input.

**Acceptance criteria (verbatim)**
- **AC1:** the median `workerBootMs` falls by at least half, without changing `clinicalBehaviorDigest()` or the one-process-per-case isolation, unless the change ships with a new live clinical report.
- **AC2:** case 29 passes at 16 loops per core under a CPU quota (`docker --cpus=4`).
- **AC3:** unit, integration and e2e coverage.

**Approach.** Characterise the start-up first, then pick one option. Record the measurements for each option you try in `clarify.md`.

1. **Profile the start-up.** Use `node --cpu-prof`, or the `VET_EVAL_TIMINGS` fields, plus `--trace-...` where useful. Record how much of `workerBootMs` goes to resolution, linking, evaluation and the SDK's own initialisation.
2. **Options that keep both the digest and the isolation:**
   - **(a) Load lazily on the worker's side.** The eval worker does work before it needs the SDK, such as building the store, approvals and audit. Find out whether `createSessionTools` can be reached through a dynamic `import()` in `lib/eval/worker.js`, which is not a digest input, so that the start-up overlaps other set-up. This only helps if it changes what is on the critical path.
   - **(b) A Node startup snapshot or compile cache.** Use `node --build-snapshot`, or `module.enableCompileCache()`, which is already in use. Snapshots need a CommonJS entry, so check whether they're feasible with an ESM SDK.
   - **(c) Bundle the eval worker's module graph** into one file at test time (esbuild or Node's own `--experimental-...` options), so resolution and linking happen once.
     - This must not touch digest inputs. The bundle is generated, gitignored and built from the same sources.
     - Prove that the scored replay output is identical: hash the reports and compare them with an unbundled run.
     - Adding a dev dependency needs a clear justification and the audit gate.
   - **(d) Reuse workers.** This changes the documented one-process-per-case isolation, which AC1 forbids unless the digest is also changed. Don't choose it.
3. **If no option halves `workerBootMs` without a digest change,** stop and report the measurements and the best option. Say what a digest-changing fix would be, such as a lighter import in `lib/tools.js`. Don't change digest inputs.
4. **Re-measure memory per worker** after the change, as an input to #298.

**Tests**
- **Unit:** the chosen mechanism's decision logic, for example whether the bundle is stale and when it's rebuilt.
- **Integration:** a worker started through the new path passes the isolation test from #251, where case B can't see case A's state. A corrupt or stale artifact (bundle or snapshot) falls back to the normal path, or is rebuilt, and never silently uses old code.
- **End-to-end:**
  - The median `workerBootMs` is at least halved, compared with an on-demand baseline run in the same test.
  - The scored report hashes are identical to an unbundled or unsnapshotted run.
  - `clinicalBehaviorDigest()` is unchanged.
  - Case 29 passes under the load profile. If `docker --cpus=4` isn't available locally, record that and give the validator the command.

### 3. #298 Document eval pre-warm memory and pick a default for small runners (P2, 1 point)

**Problem (round 22 V3).** Each pre-warmed eval worker uses about 185 MB. One replay peaks at about 0.87 GB with the default pre-warm depth of 4, and at about 1.5 GB with 8. Case 29 runs two replays at once. `docs/devops/eval-suite.md` doesn't say any of this, and the default of 4 isn't justified for small runners.

**Acceptance criteria (verbatim)**
- **AC1:** `docs/devops/eval-suite.md` states the per-worker and peak memory.
- **AC2:** the default `VET_EVAL_PREWARM` is justified for a 4-vCPU, 16 GB runner, or follows `availableParallelism()`.
- **AC3:** a test pins the rule that picks the default.

**Approach**
- **Measure first.** Record the resident set size per worker and the peak per replay (`process.memoryUsage().rss` in the worker, or `ps` sampling) at pre-warm 0, 2, 4 and 8, both quiet and on 4 CPUs.
- **Choose the rule and record it in `clarify.md`.** Recommended: `min(4, max(1, availableParallelism() - 1))`, possibly also capped by `os.totalmem()` so that two concurrent replays stay under about 25% of memory. Justify it for a 4-vCPU, 16 GB runner, which is GitHub's `ubuntu-latest`.
- **Keep the existing override rules.** An explicit `VET_EVAL_PREWARM` from 0 to 8 still overrides the default, and invalid values are still refused.
- **Document the numbers.** `docs/devops/eval-suite.md` states the per-worker and peak memory and the rule. Coordinate with #297: if #297 changes per-worker memory, the validator updates the numbers to the final figure.

**Tests**
- **Unit:** the default rule as a pure function of `availableParallelism` and `totalmem`, with both stubbed: 2 CPUs, 4 CPUs (4 vCPU and 16 GB), 10 CPUs, and a low-memory host. Explicit values override it, and invalid values are refused.
- **Integration:** `prewarmDepth()` with the environment unset uses the rule.
- **End-to-end:** an eval replay with `VET_EVAL_TIMINGS=1` reports the chosen depth. A test reads the documentation and checks that the numbers and the rule are present.

## Conflicts and integration order

- **Integration order:** #295, #298, #297. #297 goes last, so the validator measures its result on the final pool settings.
- The areas are separate except for the `lib/eval/workerPool.js` split described above.

## Independent validation (Claude)

Integrate `r25/integration` from `r25/plan` with `--no-ff` merges in the order above.

**Run each suite once,** except PostgreSQL, which runs twice (the second time under load). Record each command, the SHA and the counts.
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with PostgreSQL 16;
- `npm run test:storage-guard` with PostgreSQL;
- both replays, browser, Docker, and archive with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the digests compared with `main` (`08ca72e`). No change is expected.
- **For #297:** case 29 under `docker --cpus=4` at 16 loops per core, and the scored-report hash comparison.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #295: clean up only the staging path after the rename;
- #297: switch the speed-up off;
- #298: hard-code the old default of 4.

**Edge cases to probe:**
- **#295:** a failure in the clean-up itself; the rename failing; EIO at each sync.
- **#297:** a stale or corrupt artifact; the source changing between runs; an artifact left on disk after Ctrl-C; the storage guard (artifacts only in the temp directory or a gitignored build folder).
- **#298:** 1 CPU; very large memory; containers whose `availableParallelism` differs from the cgroup quota.

**Deliverable:** `specs/round-25-validation/converge.md`, containing:
- the merge record;
- the commands and their counts;
- the digests;
- the mutation results;
- the findings, with proposed titles and ACs.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR, wait for CI, and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note.
3. Close #295, #297 and #298 with evidence and ticked ACs.
4. File the findings.

## Results

_To be written after validation._
