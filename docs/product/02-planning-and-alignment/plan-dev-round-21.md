# VetScribe development plan for round 21

**Base:** `origin/main` at `d4f3256` (round 19 merged, PR #280)
**Scope:** three bug stories, in priority order
**Estimate:** 9 points
**Developers:** Claude, one per bug, working in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which handles all GitHub work.

## How the bugs were chosen

These are the next open bugs by priority. The following are excluded, and why:

- **Fixed in round 16 (PR #253) but left open:** #180, #196, #209, #236, #245 and #260. These were closed with evidence on 2026-12-27 before this plan was written.
- **Handled by another session's rounds 17 and 18:**
  - #254 and #255 (#56 review, commit 6f04dc0);
  - #256, #257 and #258 (commit da5398a);
  - #259 and #261 (#58);
  - #241 and #243 (round 17), and #242 and #248 (round 18);
  - the browser virtual-time cluster: #262, #263, #264, #270, #271 and #272, which the round 17 #243 worktree is working on.
- **Waiting for a paid live model evaluation:** #68 and #39.
- **Round 20's bug,** #93. Round 20 waits for Codex's usage limit to reset.

| Order | Issue | Priority | Points | Working area |
| ---: | --- | --- | ---: | --- |
| 1 | [#265](https://github.com/jbaker7989/VetManagementService/issues/265) The eval-replay end-to-end test exceeds its timeout under high host load | P1 | 3 | `test/eval-replay.test.js` and `scripts/eval.js` replay timing |
| 2 | [#250](https://github.com/jbaker7989/VetManagementService/issues/250) Legacy import can retain bytes that don't match its provenance | P2 | 3 | `lib/storage/legacyImport.js` and the legacy import command |
| 3 | [#237](https://github.com/jbaker7989/VetManagementService/issues/237) Overlapping healthy metric scrapes report sources down | P2 | 3 | `lib/metrics.js`, `collectOperationalGauges` |

#250 and #237 had no estimate; this plan sizes each at 3 points.

#251 (golden clinical replay exceeds its outer timeout) is the same test as #265 and is the first item of round 22, which starts from round 21's result.

## Workflow and handoff

This follows rounds 19 and 20, with **Claude developers**.

1. **Set up.** Each Claude developer works in its own new worktree from `r21/plan`, on the branch `r21/<issue>-<slug>`. Read first:
   - `AGENTS.md`;
   - `.specify/memory/constitution.md`;
   - the live issue (`gh issue view <n>`, read-only);
   - this plan.
2. **Prove the bug before fixing it.** Reproduce it on `r21/plan` exactly as the issue describes, and record the sequence. If the claimed mechanism doesn't reproduce, find out what actually happens, and fix the defect that's proven. Don't claim the issue's mechanism if it isn't proven. Look at every other path that changes the same state, not only the one the issue names.
3. **Specify first (SDD).** Write `specs/<issue>-<slug>/`, containing:
   - `spec.md`, with the ACs verbatim and given IDs;
   - `clarify.md`, a short list of decisions;
   - `plan.md`;
   - `tasks.md`;
   - `converge.md`, mapping each AC to its tests and evidence.
4. **Test first (TDD).** Write the failing unit, integration and end-to-end tests for each AC, and commit them alone as `test: red tests for #<n>`. Save that failing run as `evidence/red.log`. Then implement, and save the passing run as `evidence/green.log`.
5. **Run targeted gates only.**
   - Run your new and changed test files, plus the existing test files of the modules you touched.
   - If a test needs PostgreSQL, use one throwaway PostgreSQL 16 container, with a password from `openssl rand -hex 16` that is never committed. Remove the container afterwards.
   - Also run `node scripts/audit-gate.js` and `git diff --check r21/plan...HEAD`.
   - Run commands in the foreground with a timeout, and don't sleep-poll.
   - Don't run the full suite, the replays (except #265, whose own test is a replay), the browser suite or the Docker suite. The validator runs every full suite once.
   - Record each command and its counts in `evidence/gates.log`.
6. **Hand back.**
   - Commit on your branch. End each commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
   - Don't push, open PRs or edit GitHub issues.
   - Report with `worker_done`: the branch and head SHA, the proven reproduction, a table mapping each AC to its tests, the red and green evidence, the gate counts, and any finding you didn't fix.

### Rules for every worker

- Use synthetic data only.
- Never read or print `.env` or `agent-home/memory/*.json`.
- Make no paid model calls and use no API keys (`VET_EVAL_API_KEY=''`).
- Don't change GitHub settings, labels, secrets or issues.
- Never commit a password, key or token.
- Stay in your area, and don't weaken or delete existing tests.
- Avoid the inputs to the behaviour digests (prompts, skills, `agent-home/settings.json`, `lib/tools.js`, `lib/rxAgent.js`, `lib/rx/`). Report any change you have to make to one.

## Item plans

### 1. #265 The eval-replay end-to-end test exceeds its timeout under high host load (P1, 3 points)

**Problem.** `test/eval-replay.test.js` case "29 end-to-end" runs two full CLI replays, one after the other, through `execFile`.
- Each child has a 170-second timeout, inside a 180-second test timeout.
- Under heavy host load (a load average of about 180, or the suite running at full concurrency), the parent times out.
- The test passes in about 31 seconds when run alone.

When the parent's timeout fires, the output doesn't say which replay or which stage was slow. A cancelled child may also leave its process and its temporary report behind.

**Acceptance criteria (verbatim)**
- **AC1.** Identify the slow or blocked stage under contention and add stage-level timing diagnostics.
- **AC2.** Ensure the test remains bounded and produces actionable failure output under constrained CI or developer-machine load.
- **AC3.** Add unit, integration and end-to-end regression coverage as required by the project constitution.
- **AC4.** Confirm the normal and contention scenarios pass.

**Approach**
- **Characterise first (AC1).** Run the test under a documented, reproducible load profile, for example N busy loops equal to twice the number of cores plus `--test-concurrency` at its default, with the rest of the suite or a synthetic CPU hog alongside.
  - Instrument `scripts/eval.js --replay`, behind an opt-in `VET_EVAL_TIMINGS=1` flag that writes NDJSON timings to stderr, with no case content or values. Time process start, module load, case loading, the scoring of each case, report writing and the comparison.
  - Find where the time goes. Candidates are child start-up and module loading under CPU contention, the two runs being sequential, and per-case work.
  - Record the numbers in `clarify.md`.
- **Bounded execution (AC2).** Choose based on the evidence, and record the choice:
  - **(a)** Run the two replays **concurrently** with `Promise.all`, each with its own deadline, so the total is the maximum of the two and not their sum.
  - **(b)** Derive a single budget, with the parent deadline larger than every child deadline plus clean-up time, so the child's own timeout always fires first with a named error.
  - **(c)** Reduce the work duplicated between the two runs (for example a shared warm module cache).

  Whatever is chosen, the comparison that checks the output is **deterministic** must stay, and the test must never be weakened by skipping cases (keep `EVAL_MAX_CASES=''`).
- **Actionable failure output (AC2).** On a timeout, the assertion message names the replay (first or second), the stage it reached (from the timings) and the elapsed time. The child process is killed, its process group included, and its temporary report is removed on every failure path.
- **Related:** round 22's #251 covers the same test's golden-replay deadline. Fix the shared cause here so #251 becomes verification plus whatever is left. Write down anything you find that belongs to #251.

**Tests**
- **Unit:** the deadline and budget calculation (child deadline below parent deadline, minus the clean-up margin); the timing parser and formatter, which carries no case content.
- **Integration:** a fake child process that sleeps past its deadline. The runner kills it, names the replay and stage, and removes the temporary files. A child that exits non-zero is reported as itself, not as a timeout.
- **End-to-end:**
  - the real test under the documented load profile passes within its budget;
  - with an artificially small budget, set by an environment variable used only by the test, it fails with the named stage;
  - the normal run (no load) still passes and still compares the two reports.
  - Record both scenarios in `evidence/` (AC4).

### 2. #250 Legacy import can retain bytes that don't match its provenance (P2, 3 points)

**Problem as filed (on `397714a`).** `readLegacyStorage` hashed and parsed the bytes from its first read, while retention later **copied the path**. A file replaced during an import left a retained copy whose size and SHA-256 differed from the ledger's provenance.

**Current code (verify first).** On `d4f3256`, `retainLegacySources` in `lib/storage/legacyImport.js` (from line 112) writes `entry.bytes`, the validated bytes kept as a hidden property, with `wx`, then reads the copy back and compares its size and SHA-256 with the entry. A mismatch raises `LEGACY_RETAIN_MISMATCH` and removes the directory. This was probably fixed by #209 in round 16.

**First step.** Run the issue's reproduction on `r21/plan` and record the result.
- **If it no longer reproduces:** don't change working code for its own sake. Deliver the ACs as regression coverage, and check the parts the earlier fix may not cover:
  - **Commit order (AC1).** Does retention happen **before** the records and the import's success audit event are committed? If retention can fail after the commit, AC1 is violated: the import must either fail with nothing committed, or commit and retain atomically from the operator's point of view. Prove which, and fix it if it's wrong.
  - **Retry (AC2).** A retry after a failed retention must either reuse a consistent retained result or retain again from the same validated bytes. A partial `legacy-import-*` directory must never be left behind or reused.
  - **Diagnostics (AC2).** Errors and logs carry no source values (no patient data from the files).
  - **The other source paths.** `readLegacySource` (from line 98) and the rotated `changes.jsonl` and history sources must follow the same bytes-not-paths rule.
- **If it still reproduces:** fix it by retaining only the validated buffers, as above.

**Acceptance criteria (verbatim)**
- **AC1.** The retained copies and the committed ledger describe the same validated bytes, or the import fails cleanly with no committed records or success audit event.
- **AC2.** Retain a consistent result for each source on retry and keep diagnostics free of source values.
- **AC3.** Verify byte/hash equality at unit level, a changed-file case and committed authority state at integration level, and the normal migration command end to end.

**Tests**
- **Unit:** the retained bytes equal the validated bytes, byte for byte and by SHA-256, including the two-byte `[]` against the four-byte whitespace case from the issue; a mismatch on read-back fails and removes the directory.
- **Integration:**
  - **Changed file:** replace the source file between the read and the retention, with a test seam or barrier, and confirm the retained copy matches the ledger.
  - **Failed retention:** inject a failure into retention (for example a read-only backup directory) and confirm that no records and no success audit event are committed in the real SQLite authority (and PostgreSQL when `VET_PG_TEST_URL` is set).
  - **Retry:** a retry succeeds consistently.
- **End-to-end:** the normal legacy import command (`docs/devops/legacy-history-import.md`, or the #209 one-time import command) runs on disposable synthetic fixtures. It verifies the ledger hashes against the retained copies, and a stderr capture shows no fixture values.

### 3. #237 Overlapping healthy metric scrapes report sources down (P2, 3 points)

**Problem.** `collectOperationalGauges` in `lib/metrics.js` (around line 222) works as follows:
- `measure()` starts each source's query and stores it in the shared `inflight` map.
- A second scrape that finds the source already in flight sets `up = 0` and returns `null`, so a slow but **healthy** clinic binding read is reported as `clinic_binding 0`, and the downstream clinic gauges are left out.

**Acceptance criteria (verbatim)**
- **AC1.** Overlapping scrapes share the same in-flight source operation and each gets its result when that operation succeeds within its timeout.
- **AC2.** Genuinely slow or failing operations still time out, produce appropriate missing gauges and cannot multiply pending datastore queries. Clinic binding remains required.
- **AC3.** Unit coverage verifies the source state decisions. Integration coverage races overlapping scrapes with shared storage. End-to-end coverage sends simultaneous authenticated requests and confirms the expected metrics in both responses.

**Approach**
- **Reproduce first,** as the issue describes: block a healthy binding callback, start a second scrape, and see `clinic_binding 0`.
- **Share the in-flight operation.** When a source is already in flight, the second scrape **awaits the same promise** within **its own** timeout, using `within(existing, timeoutMs)`, instead of reporting the source as down.
  - Each scrape keeps its own deadline. A scrape that times out marks the source as down for **that** response only, and the shared query keeps running and is cleared from the map when it settles. That bounds the number of pending datastore queries to one per source (AC2).
  - Don't start a second query for a source already in flight.
- **Keep clinic binding required.** If binding times out or fails, the clinic gauges are left out, as now. If it succeeds for the shared operation, both scrapes get the clinic gauges.
- **Make the shared result safe for both scrapes.** A shared promise's result must not be changed by one scrape. Check every source in `METRIC_SOURCES`: `clinic_binding`, `database`, `approvals`, `jobs`, `snapshots`, `archive`, `catalog` and `models`.
- **Check the other users of `inflight`:** the #236 pool metrics, and anything round 19's #192 added (`vet_credential_expiry_seconds`). They must follow the same rule.

**Tests**
- **Unit:**
  - **Source states:** a decision table of source in flight or not, against settles before or after this scrape's timeout, against success or failure.
  - **Bounded queries:** never more than one pending query per source.
  - **Clean-up:** the `inflight` entry is cleared when the query settles, both on success and on failure.
- **Integration:** two overlapping `collectOperationalGauges` calls against a real SQLite authority (and PostgreSQL when it's set), sharing an `inflight` map, with a barrier holding the binding read. Both report `clinic_binding 1` and the clinic gauges. With the barrier held past both timeouts, both report it as down, and only one query ran.
- **End-to-end:** start the server, and send two simultaneous authenticated `GET /metrics` scrapes with the configured metrics token while the binding read is slowed through a test seam. Both responses contain the expected gauges.

## Conflicts and integration order

- **The areas are separate:** test and eval tooling, the legacy import, and metrics.
- **Shared files are unlikely.** `package.json` may change if #265 adds a script.
- **Round 20 (Codex, resuming about 1:27 AM)** works on migrations, deploy scripts, model data governance and `public/app.js`. #193 may touch `lib/startupChecks.js`, which no round 21 item touches. Whichever round merges second rebases on the other.
- **Integration order:** #237, #250, #265. #265 goes last so its timing changes are checked against the final code.

## Independent validation (Claude)

The validator integrates `r21/integration` from `r21/plan` with `git merge --no-ff` of each branch, in the order above.

**Run each suite once,** except PostgreSQL, and record each command, its SHA and its counts:
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with a throwaway PostgreSQL 16, twice, the second time under CPU load. The loaded run is also #265's contention scenario.
- `npm run test:storage-guard` with PostgreSQL;
- both eval replays;
- the browser suite;
- `npm run test:docker`;
- `npm run test:archive` with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the clinical and Rx behaviour digests compared with `main` (d4f3256). No change is expected.

**Mutation checks.** Revert each production change locally and confirm its tests go red:
- #237: put back `if (inflight.has(source)) { up.set(source, 0); return null; }`;
- #250: retain by copying the path instead of the validated bytes, and separately move retention after the commit;
- #265: restore the sequential 170-second and 180-second deadlines.

**Edge cases to probe:**
- **#237:** a shared query that rejects; one scrape timing out while another waits on the same query; the `inflight` map being cleared during a scrape; the metrics token rotation from #192.
- **#250:** an empty source; a source deleted between the read and retention; a symlinked source; a full disk (simulated); two imports at once.
- **#265:** a child killed by a signal; a child that never writes its report; the temporary directory after a timeout; Linux CI runner timings.

**Severity:**
- **Blocker:** wrong clinical data, data loss or a security hole.
- **Important:** a reachable defect that breaks an AC or a documented guarantee.
- **Nit:** style, docs, or a defect reachable only by changing host files.

Fix blocker and important findings test-first on the integration branch where they're in scope. Report everything else.

**Deliverable:** `specs/round-21-validation/converge.md`, containing:
- the merge record;
- each command and its counts;
- the digests;
- the mutation results;
- a findings table with proposed issue titles and ACs.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR from `r21/integration` to `main`. Wait for CI and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note.
3. Close #265, #250 and #237 with evidence comments and ticked ACs.
4. File the findings as issues.

## Results

All three bugs were accepted by the independent Claude validator. The integration head is `a4b1c94`, and the full record is in `specs/round-21-validation/converge.md`. The branches merged with no conflicts.

### What was fixed

- **#237: overlapping metric scrapes.** A second scrape now waits, within its own timeout, for the read already in flight instead of reporting a healthy source as down. There is still at most one pending query per source.
  - The validator found and fixed **V1** (important) test-first. A scrape whose own clinic-binding check failed could join another scrape's in-flight approvals, jobs and snapshots reads, and report their gauges next to `clinic_binding 0`. Gated clinic sources are now down at once for an unverified scrape. This was not a cross-clinic leak.
- **#250: legacy retention provenance.** The issue's replaced-file sequence no longer reproduces, because #209 fixed it. The developer found and fixed a real related defect: a SIGKILL during retention left a partial `legacy-import-*` directory, and #21 history discovery read it. Copies are now written and verified in a hidden staging directory, which is renamed into place only when complete.
- **#265: eval-replay load timeout.** The cause was proven: two sequential 170-second deadlines inside a 180-second test, with orphaned workers and temp directories left on timeout.
  - The two replays now run at the same time under one budget.
  - Each child runs in its own process group and temp directory, and is killed and cleaned up on timeout.
  - A timeout names the replay and the stage it reached.
  - A new opt-in, content-free `VET_EVAL_TIMINGS=1` records stage timings.
  - Case 29 takes about 15 seconds unloaded, down from about 31.

### Verification (validator)

| Check | Result |
| --- | --- |
| `npm ci` | 0 vulnerabilities |
| `npm test` without PostgreSQL | 1,854 pass, 0 fail, 53 skip (after V1) |
| `npm test` with PostgreSQL 16 | 2,007 of 2,007 on a quiet machine; 2,007 of 2,007 under 8 busy loops (case 29 took 47.7 s) |
| `test:storage-guard` | 2,011 of 2,011 (after V1) |
| Clinical and Rx replays | 36 of 36; 24 of 24 |
| Browser, Docker, archive | 64 of 64; 30 of 30; 19 of 19 |
| Audit gate, `git diff --check`, actionlint | Clean |
| Behaviour digests | Unchanged from `main` (`de58dd64…` / `d647f34b…`) |

Every mutation turned its tests red:
- #237: 6 of 9 tests;
- #250: 2 of 8 when copying the path, and 3 of 8 without the staged rename;
- #265: 1 of 14 with the sequential deadlines, and 2 of 9 without the process-group kill.

### Findings

| Finding | Severity | Outcome |
| --- | --- | --- |
| V1: an unverified scrape reported clinic gauges | Important | Fixed in this round |
| V2: the replay margin under contention is thin (154 of 170 s at 80 loops); per-case SDK loading through `lib/tools.js` | Important | Added to #251 (round 22) |
| V3: the eval CLI leaves its worker and temp directory on SIGTERM | Nit | #292 |
| V5: stale `.legacy-import-staging-*` directories are left unreported | Nit | #293 |
| V6: legacy import errors keep parser text as their cause; it reaches no log today | Nit | #294 |
| V7: a renamed retention directory is left behind if the final directory sync fails | Nit | #295 |
| V4 and V8 | Nit | Not filed: V4 is the same wait the owning scrape already has, and V8 can't happen with the real CLI |
