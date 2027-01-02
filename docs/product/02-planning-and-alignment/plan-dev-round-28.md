# VetScribe development plan for round 28

**Base:** `origin/main` at `6f7f931`
**Scope:** three bug stories, in priority order
**Estimate:** 5 points
**Developers:** Codex, in parallel. **Validator:** Claude, independent of the developers. **Coordinator:** this session, which handles all GitHub work.

This is the first of three bug rounds (28, 29 and 30) requested on 2027-01-01. Rounds 26 and 27 belong to another active session (`plan-dev-rounds-26-27.md`), so these are numbered after them.

## How the bugs were chosen

These are the open bugs by priority, after excluding work that other sessions own or that is blocked:

- **Rounds 26–27 (another session, active):** #281–#285, #287 and #325–#328.
- **Other active sessions:** #255–#261, #341, #342, #344 and #131. #254 was merged in PR #361.
- **Already merged, waiting for their owners to close them:** #317, whose AC2 also needs a paid live recording, and #360, fixed in PR #362.
- **Blocked:**
  - #297's AC2 waits on #325;
  - #274 and #278 change the behaviour digests;
  - #68 and #39 need paid evaluations;
  - the browser virtual-time cluster and the flakes #241–#243 and #248 belong to rounds 17 and 18.

The free P2 bugs, taken in issue order and grouped into rounds by working area, are:
- **Round 28:** #299, #300 and #302 (the tool anomaly tracker);
- **Round 29:** #304, #305 and #306;
- **Round 30:** #307, #309 and #310.

| Order | Issue | Priority | Points | Working area | Developer |
| ---: | --- | --- | ---: | --- | --- |
| 1 | [#299](https://github.com/jbaker7989/VetManagementService/issues/299) A small key cap can silence an active session's alerts | P2 | 2 | `lib/audit.js`: `countRecent`, the cap and eviction, `auditTrackerSettings` | A |
| 2 | [#300](https://github.com/jbaker7989/VetManagementService/issues/300) The anomaly tracker pools sessionless tool calls into one window | P2 | 2 | `lib/audit.js`: the window key for calls without a `sessionId` | A, after #299 |
| 3 | [#302](https://github.com/jbaker7989/VetManagementService/issues/302) The MCP server ignores the `VET_AUDIT_*` tracker settings and never sweeps idle keys | P2 | 1 | `agent-home/mcp/server.js`, plus an exported sweep entry point if one is needed | B |

**#299 and #300 both change `countRecent` and the key scheme in `lib/audit.js`,** so one developer (A) takes both on one branch, in order, with separate spec folders and commits. **#302 (B) uses `auditTrackerSettings` and the tracker's public surface only.** If it needs a new export, such as a `sweepIdle(at)` method, it adds it as its own function and lists it in its report, and the validator reconciles it with A's changes.

## Workflow and handoff

- **Set up.** Each Codex developer works in its own new worktree from `r28/plan`, on the branch `r28/<issue>-<slug>`. Developer A uses `r28/299-300-tracker-keys`. Read first:
  - `AGENTS.md`;
  - `.specify/memory/constitution.md`;
  - the live issues (`gh issue view <n>`, read-only);
  - this plan.
- **Prove the bug first** on `r28/plan`, using the issue's own reproduction. If the claimed mechanism doesn't reproduce, fix the defect that actually is proven, and say so.
- **Specify first (SDD).** Write `specs/<issue>-<slug>/` with:
  - `spec.md`, with the ACs verbatim and given IDs;
  - a short `clarify.md`;
  - `plan.md`;
  - `tasks.md`;
  - `converge.md`.
- **Test first (TDD).** Commit the failing unit, integration and end-to-end tests for every AC alone, as `test: red tests for #<n>`, with `evidence/red.log`. Then implement, and keep `evidence/green.log`.
- **Targeted gates only.**
  - Run your new and changed test files, plus the existing tests of the modules you touch.
  - Use one throwaway PostgreSQL 16 container only if one of your own tests needs it. Its password comes from `openssl rand -hex 16`, is never committed, and the container is removed afterwards.
  - Also run `node scripts/audit-gate.js` and `git diff --check r28/plan...HEAD`.
  - Run commands in the foreground, and don't sleep-poll.
  - Run test file lists with plain commands, not zsh array expansion: write the list to a file, then `node --test $(cat file)`.
  - Don't run the full suite, the replays, or the browser or Docker suites. The validator runs every full suite once.
- **Commit and report.** Commit on your branch, ending each commit message with `Co-Authored-By: Codex <noreply@openai.com>`. Don't push, open PRs or edit issues. Report with `worker_done`: the branch and head, the proven reproduction, the AC-to-test table, the red and green evidence, the gate counts, files outside your area, and the findings you didn't fix.

### Rules for every worker

- Use synthetic data only. Never read or print `.env` or `agent-home/memory/*.json`.
- Make no paid model calls and use no API keys. Never commit secrets.
- Don't weaken existing tests. If one must change because the AC changes the behaviour it pins, say why in the report.
- Don't change behaviour-digest inputs: `lib/tools.js`, `lib/modelViews.js`, `lib/modelDataInventory.js`, `lib/modelPrivacy.js`, `lib/intake.js`, `lib/localProposalFields.js`, `lib/rxAgent.js`, `lib/rx/`, prompts, skills and `agent-home/settings.json`. Check `clinicalBehaviorFiles` and the Rx list. `lib/audit.js` is not a digest input, but confirm that before relying on it.
- Any new PostgreSQL fixture pool gets the tolerant error listener: ignore errors only once the pool is ending (see #363).

## Item plans

### 1. #299 A small key cap can silence an active session's alerts (P2, 2 points; developer A)

**Problem.** Since #249, `createAudit` in `lib/audit.js` (from about line 106) keeps a single `recent` map of `${kind}:${sessionId}` keys under one `maxTrackedKeys` cap. At `VET_AUDIT_TRACKER_MAX_KEYS=1`, the documented minimum, a session that alternates reads and mutations evicts its own other window on every call and never alerts: 0 alerts, against 35 at the default cap. More generally, a capacity eviction resets a live window, which delays that window's alert.

**Acceptance criteria (verbatim)**
- **AC1.** The minimum cap is at least 2 keys per kind, or the cap applies per kind.
- **AC2.** A cap eviction prefers expired windows, or the windows that least recently raised an alert. (The key just touched is already never evicted.)
- **AC3.** Unit, integration and e2e coverage.

**Approach**
- **Reproduce first.** At a cap of 1, interleave `find_patient` reads and mutation proposals for one session past both thresholds, and show 0 alerts.
- **Choose, and record the choice in `clarify.md`.** Recommended: **a cap per kind.** Keep one map per kind (`bulk_reads`, `repeated_mutation_proposals`), each with its own `maxTrackedKeys`, so one kind can never evict another. Raise the validated minimum of `VET_AUDIT_TRACKER_MAX_KEYS` to 2, or document that the value applies per kind. Keep the `lib/envConfig.js` conventions and `.env.example` in step.
- **Eviction order (AC2).** When the cap is reached, first evict expired windows, starting from the oldest-touched. Only then evict the live window that least recently raised an alert, or the oldest-touched one if none has alerted. Keep the rule that the key just touched is never evicted. Each call must still visit a bounded number of keys (`sweepBatch`, plus at most one eviction). Document the bound.
- **Keep the rest of #249's contract:** thresholds, the window boundary (a stamp exactly `windowMs` old is outside), at most threshold + 1 stamps per window, and the metrics `vet_audit_tracker_keys` and `vet_audit_tracker_evictions_total{reason}`. If keys are now counted per kind, say how the gauge aggregates them. Adding a `kind` label is fine, because the values come from a closed set.

**Tests**
- **Unit, with a controlled clock:** at cap 1 per kind (or the new minimum of 2), an interleaving session alerts on both kinds. Eviction prefers expired windows, then the least recently alerting. The per-call visit bound holds. The #249 boundary and quiet-period tests still pass.
- **Integration:** real tool diagnostics through the HTTP chat route with `VET_AUDIT_TRACKER_MAX_KEYS` at its minimum. An interleaving session raises both `bulk_reads` and `repeated_mutation_proposals`.
- **End-to-end:** spawn `node server.js` with the minimum cap and drive an interleaving session over HTTP. Both alert lines appear once each, with no record values, and `/api/metrics` shows the tracker gauge.

### 2. #300 The anomaly tracker pools sessionless tool calls into one window (P2, 2 points; developer A, after #299)

**Problem.** Tool calls without a `sessionId` all key to `read:undefined` (or `mutation:undefined`). Unrelated sessionless callers, such as MCP clients, integrations or background jobs, therefore add up to a single `bulk_reads` alert. This predates #249.

**Acceptance criteria (verbatim)**
- **AC1.** Sessionless calls are keyed by source and actor, or are never counted together.
- **AC2.** No session or actor value appears in a metric label.
- **AC3.** Unit, integration and e2e coverage.

**Approach**
- **Reproduce first.** Two different sessionless callers (different `source` and `actor`) each stay under the threshold, but together they raise one `bulk_reads`.
- **Key sessionless calls by what identifies the caller.** For example, use `${kind}:nosession:${source}:${actorId}`. Only the actor's **ID** goes into the key, never a name or any clinical value. The key stays in memory and never reaches a log field or a metric label that isn't already allowlisted.
- **A call with no session and no actor** (no `source` or `actor` either) goes in its own documented bucket, `${kind}:anonymous`. Record in `clarify.md` why that one bucket is acceptable. Check every caller of `countRecent` to find out which of them can omit the session.
- **Metrics:** labels stay in closed sets. Prove it with a test that scrapes `/api/metrics`.

**Tests**
- **Unit:** the key rule. Distinct source and actor pairs never count together. The same pair does. An anonymous call goes to its own bucket. No key, log field or metric carries an actor value outside the existing allowlisted `actor` log field.
- **Integration:** two real sessionless callers (for example an MCP proposal path and a job path) each stay under the threshold and raise no alert. One caller over the threshold alerts once.
- **End-to-end:** a running server with two sessionless callers shows the same behaviour, and the metrics scrape has no actor or session values.

### 3. #302 The MCP server ignores the `VET_AUDIT_*` tracker settings and never sweeps idle keys (P2, 1 point; developer B)

**Problem.** `agent-home/mcp/server.js` (line 89) calls `createAudit({ sink })` with the defaults. It doesn't read `VET_AUDIT_WINDOW_MS` or `VET_AUDIT_TRACKER_MAX_KEYS`, which `server.js` validates strictly through `auditTrackerSettings(process.env)`, at line 1616. Nothing sweeps the MCP server's tracker while it's idle, so its expired keys drain only when later calls arrive.

**Acceptance criteria (verbatim)**
- **AC1.** The MCP server reads and validates the same `VET_AUDIT_*` settings as `server.js`, using the `lib/envConfig.js` conventions.
- **AC2.** Idle expired keys are swept on a bounded timer or on each call, and a test proves an idle MCP process ends with no expired keys.

**Approach**
- **Reproduce first:**
  - start the MCP server with `VET_AUDIT_TRACKER_MAX_KEYS=abc` and show that it is accepted, where `server.js` refuses it;
  - make calls for many sessions, go idle past `windowMs`, and show the keys are still held.
- **Settings.** Use `createAudit({ ...auditTrackerSettings(process.env), sink })`. An invalid value stops MCP start-up with the same reviewed diagnostic style `server.js` uses, for example the `startupGuard` convention. Check how #279's registry diagnostic exits, and match it.
- **Idle sweep.** Add a bounded, `unref()`'d interval that runs one bounded sweep, for example every `windowMs`, capped at some minimum period. It must not keep the process alive, and must stop on shutdown. If `createAudit` has no public sweep, add a small exported method such as `audit.sweepIdle(at)` that calls the existing bounded `sweep`. This is the only `lib/audit.js` change in #302. List it in your report, because developer A also edits `lib/audit.js`.
- **Metrics.** The MCP server has no metrics scrape, so record in `clarify.md` whether a stderr diagnostic is needed. The recommendation is not to add one.

**Tests**
- **Unit:** the sweep timer, with a fake clock. It is unref'd, it is bounded, and it stops on close.
- **Integration:** `createAudit` with the MCP server's settings rejects invalid values.
- **End-to-end:**
  - spawn `agent-home/mcp/server.js` over stdio with an invalid `VET_AUDIT_TRACKER_MAX_KEYS`: it exits with a reviewed one-line diagnostic and no stack trace;
  - spawn it with a short `VET_AUDIT_WINDOW_MS`, make calls for several sessions, go idle, and show through a test-only probe that the tracker holds 0 expired keys and the process still exits normally on stdin close.

  The probe should be off by default, for example a diagnostic request enabled only when `NODE_ENV=test`.

## Conflicts and integration order

- **Integration order:** developer A's branch (#299, then #300), then #302. #302 rebases its small `lib/audit.js` export onto A's changes.
- **Other sessions:** rounds 26–27 work on lint and format (#281), operator tooling (#282), the archive keyring (#283), error-log registration (#284), probe paths (#285), the E2E launcher (#287) and the eval bundle (#325, #326). **#284 may touch the error-logging helpers that #302's start-up diagnostic uses.** Whichever merges second rebases. If #281's lint gate lands first, the new code must pass it.

## Independent validation (Claude)

The validator integrates `r28/integration` from `r28/plan` with `git merge --no-ff` in the order above, then merges the latest `origin/main`.

**Run each suite once,** except PostgreSQL, which runs twice (the second time under 8 busy loops). Record each command, the SHA and the counts.
- `npm ci`;
- `npm test` without PostgreSQL;
- `npm test` with PostgreSQL 16;
- `npm run test:storage-guard` with PostgreSQL;
- both replays, the browser suite, the Docker suite, and the archive suite with PostgreSQL;
- the audit gate, `git diff --check` and actionlint;
- the digests compared with `main`. No change is expected.

**Mutation checks.** Revert each change locally and confirm its tests go red:
- #299: go back to one shared map;
- #299: evict the oldest key regardless of expiry;
- #300: go back to `${kind}:${sessionId}` for sessionless calls;
- #302: go back to `createAudit` defaults;
- #302: drop the idle sweep.

**Edge cases to probe:**
- **#299:** a cap at the new minimum; a session right at the threshold when eviction happens; a clock going backwards; 100,000 keys per kind.
- **#300:** an actor with no ID; an ID with odd characters; a very long ID (is the key length bounded?).
- **#302:** SIGTERM while a sweep is running; a `windowMs` of 1; stdin closing during a sweep.

**Deliverable:** `specs/round-28-validation/converge.md`, with the merge record, commands and counts, digests, mutation results, and findings with proposed titles and ACs.

## Delivery (coordinator)

1. Write the Results section.
2. Open a PR, wait for CI, and merge with a merge commit. Never merge on red; a filed flake may be rerun once, with a note. A failure in one of this round's own tests is never treated as a flake.
3. Close #299, #300 and #302 with evidence and ticked ACs.
4. File the findings.

## Results

Codex developed the fixes. The independent Claude validator accepted all three bugs, with no blocker or important findings. The integration head is `fd0e77a`. Both merges were clean, and merging `origin/main` was a no-op because it was still at `6f7f931`. The full record is in `specs/round-28-validation/converge.md`.

### What was fixed

- **#299: the tracker now caps each kind separately.** The bug reproduced: 30 alternating read and mutation pairs at a cap of 1 gave 0 alerts, against 35 at the default cap. `bulk_reads` and `repeated_mutation_proposals` now have separate windows and separate caps, so one kind can never evict the other. When the cap is reached, the tracker evicts expired windows first, then the window that least recently raised an alert. The key just touched is never evicted, and the per-call visit bound still holds.
- **#300: sessionless calls are kept apart.** The bug reproduced: 10 and 11 reads from two different sessionless callers were pooled into one false alert. Sessionless calls are now keyed by source and actor ID, with a separate anonymous bucket. The keys are bounded and private, and metric labels still come only from closed sets. An inventory of callers shows no production path is sessionless today (chat, intake and MCP all supply a session), so this fix is defensive. No production route was changed; this was the coordinator's decision.
- **#302: the MCP server shares the web service's tracker settings.** Before the fix, the MCP server accepted `VET_AUDIT_TRACKER_MAX_KEYS=abc` and kept 40 expired keys while idle. It now reads and validates the same `VET_AUDIT_*` settings as `server.js`, through `auditTrackerSettings`. An invalid value stops start-up with a one-line diagnostic. A bounded, `unref()`'d timer sweeps idle keys. `agent-home/mcp/audit.js` reuses `createAudit` and has no duplicate tracker.
  - **V2 (fixed here):** `.env.example` and `metrics.md` now document the MCP behaviour.

### Verification (validator, at `fd0e77a`)

| Check | Result |
| --- | --- |
| `npm test` without PostgreSQL | 2,227 pass, 0 fail, 130 skip |
| `npm test` with PostgreSQL 16 | 2,470 pass and 1 fail, both quiet and under 8 busy loops. The failure was the filed flake #242 both times, and it passed on rerun. |
| `test:storage-guard` | 2,470 pass and 1 fail (#242, which passed on rerun). Write check passed across 247,934 records. |
| Clinical and Rx replays | Pass (36 and 24 cases). The golden replay took 37.7 s unloaded and 34.7 s loaded. |
| Browser | 71 of 71 |
| Docker | 33 of 33. The first run failed one test because actionlint had no `.git` in the extracted archive; it passed after `git init`. |
| Archive | 19 of 19 |
| Audit gate, `git diff --check` and actionlint | Clean |
| Behaviour digests | Unchanged; all 39 inputs were unmodified |

All six mutations turned their tests red.

Earlier PostgreSQL runs were discarded. One used a fixture without TLS. The others were broken by host maintenance sleep, because `caffeinate` had expired; the sleep also caused an 82 s Docker clock skew and a hang in `legacy-history-e2e`. The final runs used `caffeinate -ims` and a timeout.

### Findings filed

| Finding | Issue |
| --- | --- |
| V1: the tracker should use a monotonic clock, so a wall-clock rollback can't delay eviction (predates #249) | #367 |
| V3: `legacy-history-e2e` can hang `npm test`, because it has no timeout and its fetches are unbounded | #368 |
| V4: document and detect the TLS-enabled PostgreSQL fixture that the #222 and storage-guard e2e tests need | #369 |
| V5: #242 failed in 3 of 3 clean full PostgreSQL runs | Evidence added to #242 |
| #300 developer follow-up: emit a tool diagnostic for accepted integration proposals | Recorded in `specs/300-*/clarify.md`; not filed, because it is a feature |
