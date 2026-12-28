# VetScribe development plan for round 24

**Base:** `origin/main` at `a8fac50` (round 23 merged, PR #308)
**Scope:** three bug stories, in priority order
**Estimate:** 3 points
**Developers:** Claude, one per bug, working in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which does all the GitHub work.

## How the bugs were chosen

These are the next open bugs by priority. No P0 or P1 bug is free: the rest belong to the other session's rounds 17 and 18, or need paid live evaluations (#68 and #39). Among the P2 bugs, in issue order, these are skipped:
- #93, which is in round 20 (being validated);
- #241, #242 and #243, which are in rounds 17 and 18;
- #248, which is in round 18;
- #274 and #278, which change the behaviour digests.

The next three are #292, #293 and #294.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#292](https://github.com/jbaker7989/VetManagementService/issues/292) The eval CLI leaves its worker and temp directory behind on SIGTERM | P2 | 1 | Only AC3 is left: documentation beside `runReplay` (`test/helpers/evalReplay.js`) and in `docs/devops/eval-suite.md` |
| 2 | [#293](https://github.com/jbaker7989/VetManagementService/issues/293) Legacy import leaves stale staging directories unreported | P2 | 1 | `lib/storage/legacyImport.js` (staging), `scripts/migrate-legacy-json.js` |
| 3 | [#294](https://github.com/jbaker7989/VetManagementService/issues/294) Legacy import errors keep parser text as their cause | P2 | 1 | `lib/storage/legacyImport.js` (`parseCollection` and `parseChanges`, `legacyInvalid`) |

**Round 20 overlap.** Round 20's validation (Codex items #182, #275, #193 and #93) is running alongside this round. It touches migrations, deploy scripts, model views, intake, `public/app.js` and the eval cases. None of round 24's files overlap with it, but `docs/devops/eval-suite.md` might. Whichever round merges second rebases.

## Workflow and handoff

The same as rounds 21 to 23:
- **Prove the bug first** on `r24/plan`.
- **Spec Kit:** `spec.md` (the ACs verbatim, with IDs), a short `clarify.md`, `plan.md`, `tasks.md` and `converge.md`.
- **Test first:** commit the red tests on their own, then fix to green, keeping the red and green evidence.
- **Targeted gates only:** your new and changed tests plus the existing tests of the modules you touch, the audit gate and `git diff --check r24/plan...HEAD`. Run commands in the foreground, and don't sleep-poll.
- **Commit** on `r24/<issue>-<slug>`, with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Don't push, open PRs or edit issues.
- **Report** with `worker_done`.

The worker rules are unchanged:
- synthetic data only;
- never read `.env` or `agent-home/memory/*.json`;
- no paid calls or keys;
- never commit secrets;
- don't weaken tests;
- don't change behaviour-digest inputs;
- new PostgreSQL fixture pools use the tolerant error-listener pattern.

**#293 and #294 both edit `lib/storage/legacyImport.js`.** Keep each change to its own functions: #293 touches the staging and retention helpers and the migrate command, and #294 touches the parsers and `legacyInvalid`. The validator merges #294 first.

## Item plans

### 1. #292 The eval CLI leaves its worker and temp directory behind on SIGTERM (P2, 1 point; only AC3 is left)

AC1 and AC2 were delivered by round 22's V1 (PR #303): on SIGINT or SIGTERM, the CLI kills every worker and removes their directories and the compile cache. The tests are in `test/eval-interrupt-cleanup.test.js`, and both ACs are ticked on the issue.

**Acceptance criterion left (verbatim)**
- **AC3:** the Windows limitation is documented beside `runReplay`.

**Approach**
- **Find the limitation first.** `test/helpers/evalReplay.js` (lines 28–52) kills a whole process group only on POSIX. On `win32` it kills only the CLI child, so pre-warmed workers can outlive it until they exit.
- Also check `lib/eval/workerPool.js` and `scripts/eval.js` for the same limitation, so the documentation is accurate.
- **Document it:**
  - in a comment above `runReplay` (and above `abortSync` in the pool, if it applies there);
  - in a short "Platform notes" paragraph in `docs/devops/eval-suite.md`, saying what is and isn't cleaned up on Windows, and what an operator should do about it.
- **Add a test only if it's cheap:** a unit test that pins the documented behaviour. For example, the kill target is the group on POSIX and the child on `win32`, with `process.platform` stubbed.
- **Don't change behaviour.**
- **The Spec Kit set can be minimal:** a `spec.md` with the three ACs, of which AC1 and AC2 are cited as delivered, and a `converge.md`.

### 2. #293 Legacy import leaves stale staging directories unreported (P2, 1 point)

**Problem.** #250's staged retention (round 21) writes copies into a hidden `.legacy-import-staging-*` directory and renames it into place only once it is complete. If the import is killed mid-copy, that hidden directory stays behind, and later runs leave it there too. Nothing ever discovers or reuses it, but nothing reports or removes it either.

**Acceptance criteria (verbatim)**
- **AC1:** `migrate:legacy-json` reports any `.legacy-import-staging-*` directory older than a set age, giving a count and no paths, or removes it when no import holds the authority's write lock.
- **AC2:** an integration test with an orphan staging directory.

**Approach**
- **Reproduce first:** start an import, SIGKILL it during retention (reuse `test/helpers/killDuringRetention.mjs`), then run the import again. The orphan directory is still there and nothing mentions it.
- **Choose report, remove, or both, and record it in `clarify.md`.** Recommended:
  - always **report** orphans older than the set age, as a count only;
  - **remove** them only when it's provably safe, meaning no other import is running.
- **Defining "safe" needs care.** `migrate:legacy-json` is a one-time command (#209). Check how it excludes concurrent runs (the authority's write lock, or an advisory or `acquireLock` lock). Remove orphans only while that exclusion is held, and only ones that this attempt didn't create.
- **Set the age** with a constant or option, for example 1 hour, and say why.
- **Output:** a closed message such as `legacy import: removed 2 stale staging directories` or `found 2 stale staging directories older than 1h`, with no paths and no source values.

**Tests**
- **Unit:** the age filter, and the report message (a count with no path).
- **Integration:** a real temporary backup directory with one orphan staging directory older than the age and one younger. The import reports or removes only the old one, and never touches a directory a concurrent import is using. Simulate that with a held lock.
- **End-to-end:** run `npm run migrate:legacy-json` (or `node scripts/migrate-legacy-json.js`) on synthetic fixtures with a planted orphan. The output contains the count and no path.

### 3. #294 Legacy import errors keep parser text as their cause (P2, 1 point)

**Problem.** `legacyInvalid(message, cause)` in `lib/storage/legacyImport.js` (line 12) wraps the JSON parser's error as the `cause` of `LEGACY_INVALID`. That error message quotes source text, which can contain patient data. Today it reaches no stdout, stderr or durable record, because the CLI prints only closed codes. It is still a latent leak for any future caller that logs `cause` or uses `util.inspect`.

**Acceptance criteria (verbatim)**
- **AC1:** `parseCollection` and `parseChanges` keep at most the parser's position, not its message.
- **AC2:** a unit test checks that `util.inspect` of the error contains no fixture value.

**Approach**
- **Reproduce first:** feed bad JSON that contains a canary string, catch the error, and show the canary in `util.inspect(err)` and in `err.cause.message`.
- **Fix:**
  - Drop the parser error as `cause`.
  - If a position helps the operator, keep it as `{ file, line, column }` (or a byte offset) on the `StorageError`, as a number with no message text. Node's `SyntaxError` message carries the position in its text, so parse it out safely, or compute it from the bytes.
  - For `parseChanges` (JSONL), the line number is enough.
- **Check every other `cause:`** in `legacyImport.js` and `scripts/migrate-legacy-json.js` that could carry source text: zod issues, `markerInvalid` (line 78) and the history scan errors. Apply the same rule, or record why each one is safe.

**Tests**
- **Unit:** for each parser, and for each other changed path, `util.inspect(err, { depth: Infinity })` and `JSON.stringify` of the error hold no canary, and they keep the position.
- **Integration:** `readLegacyStorage` on a real temporary file with bad JSON, and the error that reaches the caller holds no canary.
- **End-to-end:** the migrate command on a bad fixture. Its stdout and stderr hold no canary, and it exits with the documented code.

## Conflicts and integration order

- **#294, then #293** (they share `legacyImport.js`), then **#292**.

## Independent validation (Claude)

The validator integrates `r24/integration` from `r24/plan` with `--no-ff` merges, in the order above.

**Run each suite once,** except PostgreSQL, which runs twice (the second time under load). Record each command, the SHA and the counts.
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with PostgreSQL 16;
- `npm run test:storage-guard` with PostgreSQL;
- both replays, the browser suite, the Docker suite, and the archive suite with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the digests compared with `main` `a8fac50`. No change is expected.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- **#293:** remove the report and the sweep.
- **#294:** put back `cause: parserError`.
- **#292** is docs only. Check that the documented behaviour matches the code.

**Edge cases to probe:**
- **#293:** an orphan younger than the age limit; a symlinked staging directory; a staging directory that holds a file; a permission-denied directory; two imports at once.
- **#294:** a parser error whose message has no position; a 10 MB line; non-UTF-8 bytes.

**Deliverable:** `specs/round-24-validation/converge.md`, containing:
- the merge record;
- the commands and their counts;
- the digests;
- the mutation results;
- the findings, each with a proposed issue title and ACs.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR, wait for CI and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note.
3. Close #292, #293 and #294 with their evidence and ticked ACs.
4. File the findings.

## Results

The independent Claude validator accepted all three bugs and needed no fixes. The integration head is `a5186a8`, with validated code at `c22d751`. The branches merged with no conflicts, and `legacyImport.js` auto-merged cleanly. The full record is in `specs/round-24-validation/converge.md`.

### What was fixed

- **#294: legacy import errors keep no parser text.** No `LEGACY_INVALID` keeps the JSON parser error as its `cause`. A collection keeps only a numeric position (`{ file, offset, line, column }`), and a change log keeps `{ file, line }`. Every other legacy `cause` was reviewed and none carries source text.
- **#293: stale staging directories are reported and swept.** `migrate:legacy-json` counts `.legacy-import-staging-*` directories older than 1 hour and reports the count, with no paths. It removes them only while holding the new `legacy-json-import` lock.
  - The lock waits a bounded 6 seconds (`IMPORT_LOCK_WAIT_MS`), just past the 5-second SQLite lease. A rerun straight after a kill, or a concurrent rerun, therefore still ends `imported` or `already_imported`, and "re-running the import is safe" still holds.
  - A run that overlaps a longer import gets a clean `IMPORT_IN_PROGRESS` (exit 2) after the wait.
  - The coordinator had first proposed a 30-second wait. The developer reported that the clinic owner chose the 6-second option directly; this is to be confirmed with the owner.
- **#292: the Windows cleanup limitation is documented (AC3).** AC1 and AC2 were delivered in round 22. On `win32`, `runReplay` kills only the CLI and not its process group. This is now documented beside `runReplay`, beside the signal handlers in `scripts/eval.js`, and in a new "Platform notes" section of `docs/devops/eval-suite.md`. The behaviour is pinned by tests with an emulated `win32`.

### Verification (validator, at `c22d751`)

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 1,930 pass, 0 fail, 55 skip |
| `npm test` with PostgreSQL 16 | Run 1: 2,085 pass, 3 fail. Run 2, under load: 2,086 pass, 1 fail, 1 cancelled. Every failure was a known timing test outside round 24, and passed on rerun (13/13, and 9/9 under load). |
| `test:storage-guard` | Every write check passed. Timing tests were flaky at a host load average of 30 to 59, because round 20's validation ran at the same time. |
| Clinical and Rx replays | 36 of 36; 24 of 24 |
| Browser, Docker, archive | 64 of 64; 31 of 31; 19 of 19 |
| Audit gate, `git diff --check`, actionlint | Clean |
| Behaviour digests | Unchanged from `main` (`a8fac50`) |

All 25 of round 24's own tests passed in every full run.

Every mutation turned its tests red:
- #294: 9 of 10;
- #293: 7 of 12 without the sweep and the report, 3 of 12 with removal outside the lock, and 4 of 17 with no lock;
- #292: 2 of 3.

Edge-case probes:
- On SQLite and on PostgreSQL, four concurrent imports, and reruns 1, 5 and 7 seconds after a SIGKILL, all ended `imported` or `already_imported`.
- A run that overlapped a 12-second retention got `IMPORT_IN_PROGRESS` after 6.2 seconds.

### Findings filed

| Finding | Issue |
| --- | --- |
| V1: a long SQLite write makes the lock wait report `STORAGE_BUSY` instead of `IMPORT_IN_PROGRESS` | #309 |
| V2: an unlistable `backups/` directory now fails the import | #310 |
| V4: storage errors keep raw driver errors as their cause (pre-existing) | #311 |
| V5: invalid UTF-8 in source values is replaced silently (pre-existing) | #312 |
| V6: on Windows, the kill message is inaccurate and stale eval temp directories are never swept | #313 |
| V7: flaky test, HA-03 integration (`fenced` instead of `ran`) under load | #314 |
| V3: direct `importLegacyJson` callers don't take the lock; the only one is the eval seed's temp directory | Not filed |
