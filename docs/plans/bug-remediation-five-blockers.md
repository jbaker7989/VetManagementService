# VetScribe remediation plan for five post-review blockers

## Scope and baseline

[The original six-story plan](bug-rounds-next-six.md) remains authoritative for #254, #255, #256, #257, #258, and #261. All six have local commits and candidate test evidence. They have neither been pushed nor completed on GitHub, and all six were open when checked on 2026-12-30. The candidate has open publication gates. The earlier passing focused tests, deterministic replays, and migration readiness check do not cover the five defects below. [Current-main integration evidence](bug-rounds-current-main-integration.md)

| Reference | Pinned value |
| --- | --- |
| Candidate branch | `jbaker7989/codex-current-main-six-stories` |
| Code used to reproduce the defects | `995896e2cad641134b263c9e0e2dcca3c3d5d401` |
| Evidence tip and parent of this plan commit | `9fd706e7b56f15c12a7b93d98a5a380bb13633a6` |
| Live upstream `main` at inspection and pinned-main mixed-version fixture | `87026260be40c646cbefa0ab0714e3fc517d3035` |

The acceptance criteria below follow the live GitHub issues read on 2026-12-30. All five were open. Preserve the issue's AC numbering in the implementation artifacts.

| Issue | Priority | Live issue updated (UTC) |
| --- | --- | --- |
| [#340 Claim starvation](https://github.com/jbaker7989/VetManagementService/issues/340) | P1 | 2026-12-30 02:35:54 |
| [#341 Stale worker publishes a second draft](https://github.com/jbaker7989/VetManagementService/issues/341) | P0 | 2026-12-30 02:37:10 |
| [#342 Old verifier rejects valid hops](https://github.com/jbaker7989/VetManagementService/issues/342) | P1 | 2026-12-30 14:47:07 |
| [#343 Old worker skips paused jobs](https://github.com/jbaker7989/VetManagementService/issues/343) | P1 | 2026-12-30 14:47:10 |
| [#344 Failed replacement loses a pending draft](https://github.com/jbaker7989/VetManagementService/issues/344) | P0 | 2026-12-30 14:47:12 |

## Spec Kit and TDD completion gate

Follow the [VetScribe constitution](../../.specify/memory/constitution.md).

1. At story start, run `gh issue view "$issue" --repo jbaker7989/VetManagementService --json number,state,title,body,labels,updatedAt,url`. Preserve the live ACs and their IDs in `specs/<issue>-<slug>/spec.md`. Include the candidate SHA, dependency SHA, reproduction, and cited issue. If an issue has changed, reconcile the ACs before implementation.
2. Run the Spec Kit agent action `speckit.clarify` on that spec and record answers by AC. Write `plan.md` with the chosen transaction or rollout contract and `tasks.md` with test and implementation order. Use `speckit.checklist` for observable requirements, failure boundaries, data and version compatibility, recovery, and regressions. Run `speckit.analyze` across the live issue, spec, plan, tasks, and checklist. Resolve every uncovered AC and record the findings before production edits. `specify version`, `specify artifact list --json`, and `specify workflow list` inventory the available runner. The inspected checkout exposes agent actions with Specify CLI 1.0.13 and has no installed workflow. Record the action, inputs and outcome of each review in the story.
3. Start with the smallest behavior-level reproducer, then add the independent unit, real-datastore integration, and normal-entry E2E tests in the table. Use the planned filenames or update the task list and commands together. Commit tests before editing production code. Run the story's command against the pre-fix code with its prerequisite present and record assertion failures with the expected causes. Passing controls can be recorded as such. Missing code, skipped adapters, or setup failures do not establish red evidence.
4. Run the same command at green and after refactor. Keep `evidence/red.log`, `evidence/green.log`, and `evidence/refactor.log` or link equivalent logs, with baseline, red, green and final SHAs, exact commands, versions, exit status, counts by level and adapter, and observations per AC. Record a final rerun if no refactor is needed. In `speckit.converge`, match every AC through the checklist, task, assertion, and final evidence. Record the three passing levels and affected regressions in `converge.md` and the eventual PR evidence. A failure, cancellation, skipped required case, or unresolved AC blocks story integration.

Use Node 24, local synthetic patients and visits, fixture OIDC/roles, scripted model results, deterministic barriers and fault injection, and disposable databases. Use real SQLite and PostgreSQL authorities for dual-adapter cases. #342 and #343 require real PostgreSQL with pinned executables in separate processes and the same test schema within each ordering. Use isolated fixture schemas across cases. Reuse `test/helpers/durableAdapters.js`, `test/helpers/ma15.js`, and the compatibility fixtures where applicable. Stub only external inputs or the targeted fault, and read committed state through an independent connection. Drive the normal worker via `runOnce()` or `startAgentWorker()`. Stop workers before closing servers, pools and fixture directories. Inject an authority-consistent expiry with a barrier and the datastore clock on PostgreSQL. Never wait for real lease expiry or use a paid or live model.

### #340 P1 · Find due jobs beyond the claim page

**Clarify and checklist.** `createDurableState.claim` reads one `listState` page. Plan a bounded keyset scan using the `afterSeq` contract in `lib/storage/statePages.js` or an equivalent indexed approach. Preserve stable order and one authoritative decision time per claim. Keep discovery and the claim update serialized or revalidate the selected row, owner, expiry, and eligibility in the authoritative write transaction. Define the page limit, progress and stop rules, behavior for capped short pages and invalid cursors, and when a scan yields the writer. If work per invocation is capped, prove subsequent passes advance rather than restarting at the blocked prefix. Exercise insertion or owner changes at a cursor boundary. This is a worker claim change. #261 already covers switch transaction paging.

| New level | Issue ACs | Required assertions |
| --- | --- | --- |
| Unit | AC1, AC2, AC5 | A capped controlled authority with 10,000 earlier held or future-due rows reaches and claims row 10,001. Assert bounded requests, stable sequence, advancement after a capped short page, empty and exact-boundary cases, and invalid cursor handling. |
| Integration, SQLite and PostgreSQL | AC1, AC3, AC5 | Seed the real 10,000-row boundary on each adapter. Race two independent worker/store connections for a later due job and separately an expired running job. Assert single claims, stable order, page bounds, preservation of earlier rows, and switch/lease behavior. |
| E2E | AC1, AC4, AC5 | Read the result of a normal authenticated visit close or Re-run through the real worker and staff queue. Keep more than 10,000 earlier held or not-due jobs and leave the clock fixed. Assert the later draft and its single attempt audit while the backlog remains untouched. |

**Expected red.** Claim returns null after the first page, and the worker leaves the due job queued with no proposal or attempt. **Green and refactor gate.** Record the observed page/query sizes, winning claim, final job state, and proposal/event counts. Rerun #261 paging and the expiry/recovery controls below.

```sh
node --test test/remediation-340-{unit,integration,e2e}.test.js
```

### #341 P0 · Fence worker proposal publication

**Clarify and checklist.** Use the real `park()` gap after `cancelSession()` and before durable insert. Trace `lib/agents/jobs.js`, `lib/approvalGate.js`, `lib/pendingStore.js`, `lib/durableState.js`, and `lib/store.js`. Check the current claim token, live lease on the authority clock, scoped job and admitted run inside the serialized proposal write. The fence must cover draft mutations, including cancellation of another worker's draft, and success-attempt audit publication. Keep lease-loss outcomes separate from ordinary model errors and preserve #257 abandoned-attempt debt. Document the linearization point for proposal, audit and job link. Include PostgreSQL serialization retry and SQLite writer-lock contention. Update in-memory approvals and fire callbacks only after a confirmed durable outcome. If publication, its event and completion use separate transactions, fence the later writes and specify how a new current claimant adopts an already committed draft and repairs missing evidence. Leave #344's failure-atomic replacement behavior for its dependent change.

| New level | Issue ACs | Required assertions |
| --- | --- | --- |
| Unit | AC1–AC4 | Force takeover just after the real pre-write check using a promise barrier. Exercise stale token, expired lease without takeover, and current/live controls. Independently stop before insert, before success audit, and before job update, and verify each side effect is guarded or belongs to a committed, serialized operation. |
| Integration, SQLite and PostgreSQL | AC1–AC3, AC5, AC7 | Two stores/workers and separate approval gates share an authority. Block A before insert, expire its lease, let B finish, then release A. Repeat at the proposal event, success-attempt audit, and job-update boundaries. For a barrier inside a held writer transaction, prove takeover waits or observes the committed result and then adopts it. Count pending and terminal proposal IDs, creation and attempt events, and model calls per attempt. Require one durable proposal and creation event, a job link to its run, and zero stale success writes or cancellation of B's draft. Exercise #256/#257 recovery and switch/Re-run controls. |
| E2E | AC1–AC3, AC6, AC7 | An authenticated close starts the worker. Repeat the takeover through the normal worker entry and compare the staff queue and visit runs before and after A resumes. Assert one reviewable draft, the winning proposal ID, and consistent audit evidence. |

**Expected red.** A returns after B has finished and persists a second proposal and creation event while the job stays linked to B. Boundary variants expose a stale side effect or an incomplete recovery path. **Green and refactor gate.** Record the ordered barrier trace and durable IDs on both adapters, including when a committed result is adopted with no new model call. Rerun #256, #257, #258, clinic switch and turn-lease controls.

```sh
node --test test/remediation-341-{unit,integration,e2e}.test.js
```

### #342 P1 · Roll out hop writes after readers can verify them

**Clarify and checklist.** Prefer a reader-first expansion with an enforceable hop-write gate. Pin the deployed previous image and test unmodified pinned-main as the review baseline. Apply the additive schema with hop writes disabled. Stage an immutable reader-capable bridge that understands both row formats while continuing to write legacy rows. Drain legacy app replicas, background verifiers and archive readers, and enforce the reader floor before enabling new-format writes. Use the managed deployment and migration readiness paths for the floor and old-role/connection exclusion. Test that an already-open legacy reader cannot survive activation and that a stale instance cannot reconnect or rejoin. Make admission fail closed unless the deployment confirms the reader floor and exclusion of old sessions. Keep handoffs that require hop writes gated during the overlap. After activation, rollback is allowed to the reader-capable bridge. Falling back to pre-bridge code requires an explicit compatible restore/cutover with the pre-activation restore point and an accounted-for recovery boundary.

Record the behavior for AC2 in clarify. Under the gated rollout the prior supported reader of a new hop is the immutable bridge image, and unmodified pre-bridge code is explicitly excluded before the first hop write. Exercise both cases. Preserve the released migration prefix and checksums, including 007 and 009, the 010 nullable hop fields, legacy row shape and hashes, current verifier checks, and archive projection. Inspect `lib/agentMessages.js`, the store verifier, PostgreSQL authority, retained-table projections, archive verifier, and `scripts/compat-previous-release.sh`. The generic migration test checks readiness and old writes and is required in addition to the new mixed-row test.

| New level | Issue ACs | Required assertions |
| --- | --- | --- |
| Unit | AC1, AC3 | Check rollout decisions for unknown/legacy, drained, bridge and active states. Verify legacy canonical fixtures keep their hashes and hop fixtures cover depth and parent fields with intact verification and archive mapping. |
| Integration, PostgreSQL | AC1–AC3 | Open pinned-main, populate a legacy chain, apply the candidate migration and replay application. While both readers are online, verify the legacy chain from each and assert new hop writes are gated. After exclusion of legacy readers, write a valid new depth-1 hop and linked child/response via the current store. Verify full chain, head, old rows, hop projection and archive export/verify using the prior supported bridge and current app. Assert legacy reconnection/rollback is refused at the floor, and fresh and upgraded ledgers agree. |
| E2E, PostgreSQL deploy/compatibility | AC1, AC3, AC4 | Run the production rollout entry against disposable infrastructure with pinned replicas. Include incomplete drain and safe rollback cases. Exercise an authenticated visit close and scripted worker handoff after activation, and verify the admin agent-messages chain endpoint and archive read path. Assert no valid conversation is rejected by any serving reader throughout the supported sequence. |

**Expected red.** On `995896e`, additive migration leaves pinned-main ready but it rejects a valid hop accepted by the candidate. A gate assertion also fails because the hop is written while the incompatible reader is still serving. **Green and refactor gate.** Record image/commit identities, schema ledger, overlap and exclusion assertions, archive output, and pre-activation and post-activation rollback results. Derive the deploy fixture from the actual rollout implementation and keep its refs available to CI.

```sh
node --test test/remediation-342-{unit,integration,e2e}.test.js
bash scripts/compat-previous-release.sh "$VET_COMPAT_PREVIOUS_REF"
```

### #343 P1 · Keep paused jobs safe from prior workers

**Clarify and checklist.** Use #340's queue contract. Keep held rows outside the legacy worker's `owner: "open"` claim selection, with a collision-safe held owner or equivalent backwards-safe representation. Review every entry into held state, including visit close, pause of waiting jobs, pre-admission pause, and a retry that becomes held. The switch transaction must page the relevant owners in bounded reads and atomically update switch state, held jobs and audit counts. Preserve job IDs, deadlines, `heldFrom`, source digest, lease recovery and clinic isolation. Move pre-existing held rows written under the candidate's `open` owner safely before legacy workers can see them. Account for old HTTP/trigger writers that do not understand Pause. Route switch/trigger mutations for paused agents to compatible replicas. Gate Pause until incompatible writers are drained if routing cannot enforce this. Test enforcement for visit-close events and legacy switch requests as well as worker ticks. Also account for a prior worker that reserved the job before Pause and can still mark it skipped. Require a proven reservation barrier or a deploy-enforced drain of prior reservations before Pause is acknowledged. Define rollback with outstanding held jobs and restrict affected paths to compatible replicas while those rows exist.

| New level | Issue ACs | Required assertions |
| --- | --- | --- |
| Unit | AC1, AC2, AC5 | Apply enqueue, pause, off, resume, and pause-during-reservation/retry transitions for queued and deferred rows. Assert the legacy claim selector never matches a held row, resume preserves order and retry deadlines, Off stays terminal, and old-format held rows converge safely. |
| Integration, PostgreSQL | AC1–AC3, AC5 | Run unmodified pinned-main and current workers on one authority. Pause with current code, run the old worker against the paused job and a due control for an enabled agent, and assert no claim or skip of the held row. Exercise pause→On, pause→Off→On, reservation across pause, expiry, migration of candidate-held rows, and more than one page. Assert the intended audit counts, exact-once resume, no resurrection after Off, and clinic isolation. |
| E2E, PostgreSQL | AC1, AC2, AC4, AC5 | Use authenticated `PUT /api/agents/:id` and normal worker entries spanning the rollout. Verify a close while paused is routed safely, the held job remains present across a prior-worker tick, and supported resume yields one draft and one attempt audit. Verify an Off control is skipped intentionally and resumes no cancelled job. |

**Expected red.** The pinned-main worker claims the candidate's held row and marks it skipped. The On transition has no resumable job. **Green and refactor gate.** Record that the old worker can make progress for an enabled control, leaves the held job and its audit untouched, and the current worker resumes the original ID exactly once. Rerun the combined #340/#343 and #261 switch, Re-run and lease-recovery matrix.

```sh
node --test test/remediation-343-{unit,integration,e2e}.test.js
```

### #344 P0 · Make draft replacement and supersession failure-atomic

**Clarify and checklist.** Build on #341's fenced durable proposal seam. Replace the eager `cancelSession()` before insert with one serialized commit of the replacement, its required `workflow.proposal` event/marker, and audited supersession of the old pending draft. If using staged writes, keep the old draft actionable through staging. Make activation and retirement one atomic change and persist a recoverable outcome for both jobs. Specify ordering for overlapping triggers or Re-runs, a staff decision or expiry racing replacement, and idempotent retries after lost insert, event, or commit acknowledgement. Use the original scoped job/agent/event/run identity. Recovery of an earlier job must adopt its durably inserted result or supersession record with no fresh model call and may not undo a later valid replacement. Preserve idempotent audit, the staff queue's visibility rules and proposal cap, #256 recovery, #257 attempt debt, #258 immediate Re-run eligibility, clinic switches, and tenant isolation.

| New level | Issue ACs | Required assertions |
| --- | --- | --- |
| Unit | AC1–AC4, AC7 | Verify the replacement decision and ordering around insert and event failures, including unknown commit outcome, original-job recovery after a newer trigger, and a rejected stale claim. Assert old draft remains reviewable until the replacement commit and recovery cannot publish or supersede on behalf of the wrong run. |
| Integration, SQLite and PostgreSQL | AC1–AC3, AC5, AC7 | Inject failure before replacement insert, after a durable insert before event recording, after durable event with lost acknowledgement, and after full commit with lost acknowledgement. Cover each pre/post boundary of the selected transaction and seed the candidate's insert-only state for upgrade recovery if the fix removes that window. Reopen fresh workers and read from independent connections. Assert proposal rows across all statuses, reviewability, required events, job linkage, original-attempt debt and model counts. Reproduce both later-trigger vs original recovery and failed staff Re-run with a prior pending draft. |
| E2E | AC1–AC3, AC6, AC7 | Use authenticated close, the actual worker, staff Re-run `POST /api/visits/:id/agent-runs`, queue `GET /api/actions` with the staff session, and visit runs. Observe the prior draft during the injected fault and while recovery is pending, then verify one valid replacement after completion and zero extra invocations for the already durable original job. Include a competing review decision and a tenant-isolation control. |

**Expected red.** A later trigger removes the first insert-only draft and its original job calls the model again, or a failed Re-run insert leaves no reviewable draft. **Green and refactor gate.** Record transaction/fault order, stable original and replacement linkage, and one reviewable draft across each transition where the prior draft is still eligible, with no duplicate events. Rerun #341's boundary cases, #256/#257 recovery and #258 Re-run regression alongside the new cases.

```sh
node --test test/remediation-344-{unit,integration,e2e}.test.js
```

## Worktrees, dependencies, and integration

Start #340, #341 and #342 in separate worktrees from the evidence tip. Keep a tests-only red commit followed by fix and evidence commits. Keep #342's reader-capable bridge revision reachable from the reviewed candidate so CI can check it out before exercising activation. #340 owns claim discovery and the paging contract, #341 owns fenced job publication, and #342 owns hop storage, verification, archive and deployment compatibility. Keep edits to shared modules scoped by function. Agree on each story's owned functions and expected file overlap before editing. Review the #340/#341 `durableState.js` boundary and the #341/#342 store boundary before integration. #343 can specify and prepare fixtures early. Base its implementation on integrated #340. #344 starts shared-file implementation only after #341 is integrated and its proposal/store seam is handed over. #341 and #344 never edit shared proposal/store files concurrently. Give the coordinator ownership of the integration branch and cross-story changes.

Integrate serially in this order: **#340 → #341 → #342 → #343 → #344**. Before each integration, pin the integration head, preserve the story's reviewed tip and parent in refs, rebase the story onto the pinned head, and compare the patch series. Run these gates with the named refs set from recorded full SHAs. Keep `STORY_BASE` as the existing story branch's recorded parent. Set `REBASING_RESULT_SHA=$(git rev-parse HEAD)` after rebase and any reviewed conflict fixes.

```sh
git rebase --onto "$INTEGRATION_SHA" "$STORY_BASE" "$STORY_BRANCH"
git range-diff "$STORY_BASE..$REVIEWED_TIP" "$INTEGRATION_SHA..HEAD"
git merge-base --is-ancestor "$INTEGRATION_SHA" HEAD
git diff --check "$INTEGRATION_SHA..HEAD"
git status --porcelain
```

On conflict, inspect `git diff --name-only --diff-filter=U` and `git diff --cc`, then review both sides and the affected ACs. Require zero unresolved paths and an empty status at the gate. A semantic conflict requires both affected owners' review, their focused suites and any shared boundary cases. Create a new red checkpoint for changed behavior if the old failure evidence no longer applies. Integrate the reviewed rebased tip with `git merge --ff-only "$REBASING_RESULT_SHA"` from the integration branch. Run every integrated story's focused tests on the new head and record the resulting SHA. #343's gate includes #340 and switch/recovery coverage. #344's gate includes #341 and both supersession reproductions. Rehearse #342 and #343 together on the final tree so their deployment gating, restart and rollback behavior is compatible. Drain legacy proposal-producing workers before enabling the current publication and supersession path, since legacy workers do not honor the new fence. Rehearse with an existing pending proposal and in-flight job and check that admission, recovery and rollback keep their durable linkage.

Refresh upstream with `git fetch origin main` before final validation. If it has moved, rebuild the current-main integration with the reviewed prerequisite history and replay the six original fixes and these remediations onto it in order, checking the new migrations against the released ledger before choosing their numbers. Retain the rejected old integration tree outside the ancestry. Confirm `git merge-base --is-ancestor "$MAIN_SHA" "$CANDIDATE_SHA"` and review `git diff --name-status "$MAIN_SHA...$CANDIDATE_SHA"` for dropped current-main paths. Rebase or reconciliation invalidates earlier green evidence for the publication candidate. Repeat all final gates with the new SHAs and run mixed-version tests with both the pinned review baseline and the actual prior deployed ref where different.

## Final verification on one current-main-based SHA

Use clean Linux worktrees with Node 24 and `npm ci`. Set `VET_PG_TEST_URL` and `VET_PG_TEST_CONTAINER` to a disposable PostgreSQL 16 service configured like CI, including TLS for the recorded OIDC fixture and `pg_dump`/`psql` for restore tests. Set `VET_COMPAT_PREVIOUS_REF` to the exact previous-release SHA for the rehearsal. The mixed-version harness must load the pinned old code and bridge from separate clean checkouts and identify both in its logs. Ensure the new cases run inside `npm run test:storage-guard` with the CI service, including fixture checkout/install cleanup under permitted temporary directories. Capture `node --version`, `npm --version`, PostgreSQL version, test SHAs and per-level counts. Confirm no required case skipped. Run the following on the final SHA.

```sh
test -n "$VET_PG_TEST_URL"
test -n "$VET_PG_TEST_CONTAINER"
test -n "$VET_COMPAT_PREVIOUS_REF"
node --test test/remediation-{340,341,342,343,344}-{unit,integration,e2e}.test.js
node --test test/durable-state*.test.js test/agent-handoff-*.test.js test/ma15-*.test.js test/ma16-*.test.js test/ha06-*.test.js test/pg-migration-order.test.js test/archive-reader-*.test.js test/snapshots-archive-db-*.test.js
npm run test:storage-guard
timeout 240 bash scripts/compat-previous-release.sh "$VET_COMPAT_PREVIOUS_REF"
node --test --test-concurrency=1 test/browser/*.browser.test.js
npm run test:docker
npm run test:archive
node scripts/audit-gate.js
env VET_EVAL_API_KEY= npm run test:eval -- --replay
env VET_EVAL_API_KEY= npm run test:eval -- --suite rx --replay
git diff --check "$MAIN_SHA...$CANDIDATE_SHA"
git diff --stat "$MAIN_SHA...$CANDIDATE_SHA"
git diff "$MAIN_SHA...$CANDIDATE_SHA"
```

Establish matching current-main regression results in the same Linux fixture where a shared check fails. The integration record documents unresolved full Node/storage and Docker mount-mode runs on Darwin and a green Linux browser run for the earlier SHA. Rerun the failing command on pinned current main and on the candidate using the same runner and service setup. Require passing final Linux suites, including the formerly failing setgid cases. A baseline reproduction can diagnose a runner issue and does not waive the final gate. Have an independent reviewer read the full current-main diff, including candidate prerequisites, tests, and operational rollout/rollback changes. Resolve every known P0/P1 blocker. Sign off only after all five issue-level converge records, all existing gates, mixed-version PostgreSQL rollout evidence, and the reviewed full diff refer to the same candidate SHA.

## Deterministic-only PR route

The candidate leaves [CI](../../.github/workflows/ci.yml) identical to pinned main. It runs on PRs targeting `main` and via `workflow_call` from CD. `audit`, `test`, `docker`, and both deterministic replays in `eval` have no changed-path filter. The two live eval steps require `pull_request`, a matching path group, and a nonempty `VET_EVAL_API_KEY`. Inspect the final three-dot comparison using the same patterns as CI.

```sh
git diff --name-only "$MAIN_SHA...$CANDIDATE_SHA" -- lib/agentSession.js lib/tools.js lib/schema.js agent-home/brain/
git diff --name-only "$MAIN_SHA...$CANDIDATE_SHA" -- lib/rx/ lib/rxAgent.js agent-home/agents/rx-recommendation/ eval/rx/
git diff "$MAIN_SHA...$CANDIDATE_SHA" -- .github/workflows/
```

The reviewed candidate matches the clinical filter at `lib/agentSession.js` and the Rx filter at `lib/rx/enablement.js` and `lib/rxAgent.js`. For future authorized publication, use a normal cross-repository PR from an approved fork under a different owner into upstream `main`. GitHub withholds the evaluation secret from fork `pull_request` runs, so the existing live step conditions evaluate false and both deterministic replays run. At inspection the upstream repository was public, Actions was enabled, and first-time contributors may need maintainer workflow approval. Review the outgoing committed tree and history for sensitive material before any fork push. [GitHub Actions fork PR behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflows-in-forked-repositories)

Before any authorized PR, confirm current fork/Actions policy and required contexts with `gh api repos/jbaker7989/VetManagementService/actions/permissions`, `gh api repos/jbaker7989/VetManagementService/actions/permissions/fork-pr-contributor-approval`, `gh api repos/jbaker7989/VetManagementService/rules/branches/main`, and `gh api repos/jbaker7989/VetManagementService/branches/main/protection`. At inspection GitHub returned an empty active rules list for main and the legacy branch-protection endpoint reported no protection. Apply the full check gate above and any rules in force at publication. In the authorized PR, confirm the fork head, upstream base, and tested merge SHA. Use `gh pr checks <number> --repo jbaker7989/VetManagementService` and `gh run view <run-id> --repo jbaker7989/VetManagementService --json event,headSha,jobs` to require all four CI jobs and every required check, both replay steps successful, both live steps skipped, and storage guard, migration compatibility and Docker successful. If upstream changes, re-verify the new merge result. Keep CI, CD and required checks intact. If the fork route is unavailable or cannot meet a required check, hold publication pending a separately reviewed deterministic CI route. The plan commit leaves all implementation, CI, PR, and publication work pending.
