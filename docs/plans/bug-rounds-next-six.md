# VetScribe bug rounds

## Scope and baseline

On 2026-12-29, all six issues were open on GitHub with no assignees. The planning checkout and the live `origin/main` were at `87026260be40c646cbefa0ab0714e3fc517d3035`. The bug reports describe the Round 17 implementations of [#56 handoffs](https://github.com/jbaker7989/VetManagementService/issues/56), [#57 durable triggers](https://github.com/jbaker7989/VetManagementService/issues/57), and [#58 agent switches](https://github.com/jbaker7989/VetManagementService/issues/58). All three parent issues were open at inspection. Current `main` has an earlier worker, Re-run route, and agent switch. The Round 17 handoff engine and three-state switch are on local refs.

| Round | Issue | Priority | Proposed owner | Required feature baseline |
| --- | --- | --- | --- | --- |
| 1 | [#254](https://github.com/jbaker7989/VetManagementService/issues/254) | P0 | Handoff owner | #56 root and hop pipeline |
| 1 | [#256](https://github.com/jbaker7989/VetManagementService/issues/256) | P0 | Proposal recovery owner | #57 jobs, persistent approvals, and worker entry |
| 1 | [#261](https://github.com/jbaker7989/VetManagementService/issues/261) | P0 | Switch and storage owner | #58 switch transaction and #57 worker claim semantics |
| 2 | [#255](https://github.com/jbaker7989/VetManagementService/issues/255) | P0 | Handoff owner | #56 with the integrated #254 snapshot contract |
| 2 | [#257](https://github.com/jbaker7989/VetManagementService/issues/257) | P0 | Job recovery owner | #57 with integrated #256 adoption and #261 admission rules |
| 2 | [#258](https://github.com/jbaker7989/VetManagementService/issues/258) | P1 | Re-run owner | #57 and #58 with integrated #257 attempt auditing |

The coordinator assigns these roles in the Run, owns the branch bases and integration order, and assigns Codex as the independent validator and a separate reviewer. Each story owner owns the spec, implementation, regression evidence, and review fixes. The table assigns areas of responsibility for this Run. GitHub assignment is a separate authorized action.

| Local reference | Evidence to reuse |
| --- | --- |
| `r17-56`, `6f04dc0` | Combined #254 and #255 change. Pre-fix implementation at `619361f`. Historical evidence under `specs/056-agent-handoffs/`. |
| `r17-57`, `da5398a` | Combined #256, #257, and #258 change. Pre-fix implementation at `3d5faf9`. Historical evidence under `specs/057-durable-triggers/`. |
| `r17/58-agent-switches`, `5f91340` | #261 pagination change. Pre-fix implementation at `5d0c721`, which includes #259's worker teardown fix. Historical evidence under `specs/058-agent-switches/`. |
| `rounds-17-18-plan`, `e2a83dc` | Prior #56/#57/#58 integration, including switch and audit interactions. Its converge report records successful focused checks and unresolved full-suite and browser failures. |

Before dispatch, pin a current-main integration base with the prerequisite feature code. Reuse reviewed parent changes and the corresponding historical fixtures on a dedicated integration branch. Keep the fixes attributable to their own issues and rounds, even where earlier commits bundled them. If parent integration is still pending, use a coordinator-approved stack over the parent changes and hold promotion until the applicable dependencies are in the tested candidate. `main` alone cannot provide a meaningful red baseline when the relevant entry point is absent. An old branch passing its tests is historical evidence. Confirm the implementation and tests on the pinned candidate.

Reconcile shared files against current `main`, especially `server.js`, `lib/agentSession.js`, `lib/store.js`, the storage adapters, and audit/archive projections. Preserve the shipped `007-chat-transcripts.sql` and `009-migration-compatibility.sql`. The current ledger matches the released migration list as an ordered prefix. Append the hop migration after the latest shipped migration, with the required version header and expand-policy review of the historical inline `CHECK`. Verify fresh application, upgrade from the shipped ledger, subsequent replay, and previous-release compatibility. Carry forward #259's teardown order so timers and workers stop before the app, store, and temporary directory close. [#259](https://github.com/jbaker7989/VetManagementService/issues/259)

## Workflow for each story

Follow the [VetScribe constitution](../../.specify/memory/constitution.md) and [GitHub Spec Kit quickstart](https://github.github.com/spec-kit/quickstart.html). Create issue-scoped `spec.md`, `plan.md`, and `tasks.md` under `specs/<issue>-<slug>/`. Link the source issue, relevant parent spec, candidate base, and historical evidence. Carry the AC identifiers below through all three documents and into the test names or evidence index.

1. Specify the observable behavior and boundaries. Run Spec Kit **clarify** for open contract decisions and record the answers in the spec or `clarify.md`. Plan the affected interfaces, persistence, failure handling, and test fixtures. Run **checklist** for requirement quality and record the results in the story's checklist. Generate the implementation tasks with dependencies and named tests. Run **analyze** across the issue, spec, plan, and task list and resolve omissions before changing production code.
2. Implement from `tasks.md` in red, green, refactor order. Write the smallest test that reproduces the defect first. Add the distinct unit, real-boundary integration, and normal-entry E2E cases listed for the issue before modifying production code. Run and record the tests against the pinned pre-fix implementation. When adapting an existing candidate, run the new tests with its relevant fix absent or reverted in an isolated worktree. Production code for the feature must be present. A missing import or fixture failure is insufficient evidence for the bug. A normal-entry case that already enforces an invariant can pass at baseline. Record it as a passing control and require a behavior-level red case at the defective boundary.
3. Keep a tests-only local red checkpoint. Save the exact commands, base and test SHAs, failure assertions, and per-level counts in `evidence/red.log` or link equivalent logs from the task list. Apply the smallest fix and rerun the same tests for `evidence/green.log`. Refactor as needed and rerun focused tests for `evidence/refactor.log`, recording whether a refactor was needed. Track any skips, retries, environment blockers, and evidence for resolving failures. Keep patient data and credentials out of logs.
4. Run Spec Kit **converge** against the final diff and the issue, spec, plan, and tasks. Record the exact commands, versions, tested SHAs, exit codes, pass/fail/skip counts, and AC-to-test evidence in `converge.md` and in the story or PR record. The three new levels must all pass, in addition to the affected existing regressions. Test-only doubles may supply a scripted model, controlled time, or a narrowly scoped write fault. Integration exercises real persistence and E2E starts through the normal application or worker entry.

## Round 1

Use three separate worktrees from the pinned feature baseline. The coordinator reviews and integrates #254, then #256, then #261 so the final switch admission check has the recovered-draft contract in place. Re-run focused tests after each integration and the combined matrix on the round candidate. The #256 and #261 owners agree on the `jobs.js` seam up front. Recovery may adopt a proposal already persisted by an admitted run. A worker starting fresh work must satisfy the switch's admission rules.

### #254 · Handoff authorization uses a root-time identity snapshot

Acceptance criteria from [#254](https://github.com/jbaker7989/VetManagementService/issues/254).

- **AC1.** At root creation, copy and freeze only the approved trusted identity fields. Later changes to the caller's object cannot change authorization or any persisted hop or audit attribution.
- **AC2.** A unit test changes the original identity object after creating the root.
- **AC3.** An integration test verifies that both authorization and persisted attribution stay tied to the original identity.
- **AC4.** An E2E test verifies that the normal request path preserves identity evidence between root and hop.

**Areas and decisions.** Use #56's `createHandoffs().root()` and hop gate in `lib/agents/handoff.js`, `normalizeActor` in `lib/auditEvents.js`, and the `lib/agentMessages.js`/`lib/store.js` persistence path. Verify that `type`, `id`, `clinicId`, and `role` are the trusted actor contract. Keep the caller's object independently mutable. Check permitted and denied paths, later hops, stable run attribution, and treatment of unapproved fields under actor validation. Retain depth, allowlist, and budget behavior.

| New test | AC | Scenario and assertions |
| --- | --- | --- |
| Unit in `test/agent-handoff-unit.test.js` | AC1, AC2 | Create a root from a fixture actor, then mutate the original. Assert a frozen independent identity, the same policy decision, and the original attribution at the hop and denial boundary. |
| Integration in `test/agent-handoff-integration.test.js` | AC1, AC3 | Run a permitted chain and a denied hop through a real clinic store. Change the fixture actor after root creation. Read stored messages and audit events back and check actor fields, run ID, and absence of messages for the denied hop. |
| E2E in `test/agent-handoff-e2e.test.js` | AC1, AC4 | Close a visit via authenticated HTTP and use the scheduled worker with a scripted specialist. Verify model-visible arguments cannot change the trusted evidence used in a later hop. Read the resulting draft and conversation/audit evidence through the application's normal read paths or the fixture store. |

**Red target.** The pre-fix engine observes the changed fixture actor in authorization or recorded attribution. The worker-entry check can be a baseline control if the runner already receives only the public callback and arguments. Record both results. Compare with `r17-56:specs/056-agent-handoffs/converge.md`.

### #256 · Recover the proposal after a crash before event recording

Acceptance criteria from [#256](https://github.com/jbaker7989/VetManagementService/issues/256).

- **AC1.** Recovery adopts the durable proposal or uses idempotency or an atomic write so the same event, agent, and run cannot produce a second proposal.
- **AC2.** A red-first integration test interrupts processing after proposal persistence and before event recording. Recovery leaves exactly one proposal and makes zero additional model calls.
- **AC3.** Add unit and normal worker-entry E2E tests. Preserve recovery for a genuinely new attempt.

**Areas and decisions.** Trace `process`, `park`, and lease recovery in `lib/agents/jobs.js`, plus `recoverDraft`, durable approval writes, and proposal event recording in `lib/approvalGate.js`. Specify the persisted event/agent/run and job linkage used to identify the original proposal after restart. Keep it distinct from the replacement rules for later legitimate runs. Audit the case of a durable success event followed by a failed job-state update, and verify that recovery at the ticketed boundary does not rely on a single process cache. Cover lost acknowledgement, repeated recovery, stale lease holders, last allowed attempt, and an unrelated proposal with similar metadata.

| New test | AC | Scenario and assertions |
| --- | --- | --- |
| Unit in `test/ma15-durable-triggers.test.js` | AC1, AC3 | Exercise the recovery eligibility or proposal match decision for the original job and run, an unrelated proposal, and a genuinely new eligible attempt. |
| Integration in `test/ma15-recovery.test.js` | AC1, AC2, AC3 | Persist through the real approval gate, fail the proposal event before its append, and expire the lease. Recover with a fresh worker/approval instance on SQLite and PostgreSQL. Assert exactly one persisted proposal across all statuses, the original ID and tags, the repaired event, and no additional invocation. A control with no recoverable proposal permits one new attempt. |
| E2E in `test/ma15-durable-triggers-e2e.test.js` | AC1, AC3 | Close a visit through HTTP, hit the write fault through the actual worker, then start the recovery worker. Read the pending draft and job outcome via the app and verify stable proposal identity and the invocation count. |

**Red target.** A second persisted proposal or a second scripted model call at the ticketed crash boundary. An assertion on pending count alone could miss a cancelled duplicate. Keep #257's specific abandoned-attempt audit tests and policy in Round 2 while agreeing on the order of audit, adoption, and fresh admission.

### #261 · Apply switches across the full open queue and serialize admission

Acceptance criteria from [#261](https://github.com/jbaker7989/VetManagementService/issues/261).

- **AC1.** Off and paused transitions cover every applicable live job beyond the adapter page cap, or use a bounded strategy with the same guarantee against runnable leftovers.
- **AC2.** A job cannot start once its clinic switch is off, including a concurrent switch/claim race.
- **AC3.** Add paging/limit unit coverage, real SQLite and PostgreSQL integration coverage with more than 10,000 jobs or a controlled storage boundary, and HTTP E2E coverage of the admin change and worker outcome.
- **AC4.** Preserve transaction atomicity, accurate audit counts, and bounded datastore work.

**Areas and decisions.** Start at `store.setAgentState` in `lib/store.js`, `switchPatch` in `lib/agents/switches.js`, `lib/storage/statePages.js`, the `listState` port and both authorities, `lib/durableState.js`, worker admission in `lib/agents/jobs.js`, and `PUT /api/agents/:id` in `server.js`. Specify the switch commit and job admission points in clarify. A claim that merely reserves work cannot authorize a later start after an off commit. Preserve #58's treatment of work already admitted before the switch, including the disabled mark on its result. Validate the old cursor candidate under owner changes, expiry and interleaved agents. Its post-claim switch read alone needs race evidence. Use bounded keyset scans or an equivalent datastore operation. Keep the state change, job transitions, and `agent.switch` count in one transaction. Measure page sizes, page or query counts, and rollback when a later page fails.

| New test | AC | Scenario and assertions |
| --- | --- | --- |
| Unit in `test/ma16-switch-paging-unit.test.js` | AC1, AC3, AC4 | Walk a capped, nonempty short page and subsequent pages with a stable cursor. Check empty and exact-boundary inputs, bounded requests, and a missing or nonadvancing cursor that fails closed. |
| Integration in `test/ma16-switch-paging-integration.test.js` | AC1–AC4 | Use SQLite and PostgreSQL 16, with 10,001 synthetic rows or the real-authority `test/helpers/statePageClamp.js` seam. Verify all applicable queued/deferred/held rows, accurate counts, unrelated and expired rows, and rollback on later-page failure. Use two real connections and barriers for off winning before claim/admission, a reservation held across off, and work already admitted. Verify model calls, states, and audit outcomes in each ordering. |
| E2E in `test/ma16-switch-paging-e2e.test.js` | AC1–AC4 | Authenticate as admin, pause and turn off a populated agent with rows beyond the exercised cap, and start or release the E2E worker. Verify the HTTP result, durable audit count, no new run for the target, and progress for an enabled control agent. |

**Red target.** The old switch updates the first capped page and reports too small a count. Add adapter contract checks in `test/storage-contract/authority.test.js` for cursor semantics as needed. Compare the race assertions against the pre-fix and candidate code independently of the paging failure. Preserve the interaction with #258 where resuming a paused agent retains a future retry deadline.

## Round 2

Start on the signed-off integrated Round 1 SHA. #255 can run in a separate worktree alongside #257. Integrate #255 first, then #257, and base #258 production work on that merged state. #257 and #258 share `lib/agents/jobs.js`, leased state transitions, and MA-15 fixtures. Both may specify and prepare isolated tests early. If parallel implementation becomes necessary, agree on disjoint functions, integrate #257 first, rebase #258, and rerun both stories plus the combined switch/recovery matrix. Give the coordinator one shared integration regression for pause → retry → resume → explicit Re-run with a deterministic clock and durable audit ordering.

### #255 · Require verifiable clinic identity on a clinic-bound handoff

Acceptance criteria from [#255](https://github.com/jbaker7989/VetManagementService/issues/255).

- **AC1.** Refuse and audit a clinic-bound handoff when a staff initiator's clinic identity is missing or different.
- **AC2.** Continue to allow valid same-clinic staff and explicitly supported service initiators.
- **AC3.** Add unit, real-datastore integration, and normal-entry E2E coverage for missing, mismatched, and valid identity.

**Areas and decisions.** Build on #254 in `lib/agents/handoff.js` at `initiatorMayUse`, `authorizeHandoff`, and refusal recording. Inspect audit actor normalization and clinic binding in `lib/auditEvents.js` and `lib/store.js`, plus server and worker identity wiring. Clarify which verified service identities are supported and confirm null, absent, empty, and foreign clinic handling. Preserve the intentional unbound local behavior. A bound clinic's denial must be durable and use safe attribution. Verify that a denial does not persist an unverified tenant identity or create a hop. Track the integrated route where a foreign worker might owe a separate attempt audit, and coordinate its behavior with #257.

| New test | AC | Scenario and assertions |
| --- | --- | --- |
| Unit in `test/agent-handoff-unit.test.js` | AC1–AC3 | Parameterize absent, null, empty, different, and matching clinic identities, with supported service and unbound local controls. Check bound authorization decisions and controlled denial reasons. |
| Integration in `test/agent-handoff-integration.test.js` | AC1–AC3 | Run a bound handoff against a real SQLite/PostgreSQL store for missing and mismatched fixture staff, matching staff, and supported service. Check durable refusals, safe audit attribution, and the presence or absence of persisted hop rows and callee calls. |
| E2E in `test/agent-handoff-e2e.test.js` | AC1–AC3 | Enter through authenticated HTTP visit close and the scheduled worker. Exercise missing, mismatched, and valid clinic identity through the test worker's clinic configuration, with the staff cases exercised directly against the engine in integration. Verify refusal or success, durable evidence, and runner counts. If normal identity binding refuses before a hop, assert that entry-point denial and retain the handoff-specific audit assertion in integration. |

**Red target.** The pre-fix handoff authorizes fixture staff with a missing clinic identity. The historical E2E covered mismatched and valid workers, and the missing case needs explicit evidence. Use the real normal entry with a trusted test fixture seam, or establish that missing identity is rejected by its existing ingress contract and test that boundary. Keep staff and service controls separate.

### #257 · Recover an abandoned attempt without losing its audit

Acceptance criteria from [#257](https://github.com/jbaker7989/VetManagementService/issues/257).

- **AC1.** Recovery cannot silently advance past an attempt whose required audit event is absent from durable storage.
- **AC2.** Specify safe retry or fail-closed behavior that avoids duplicate proposals and allows unrelated jobs to make progress.
- **AC3.** Add unit, real-store integration, and normal worker-entry E2E tests that inject the audit failure and verify recovery.

**Areas and decisions.** Start at lease expiry, attempt audit, and state transitions in `lib/agents/jobs.js` and `lib/durableState.js`, the `appendAuditEvent` path in `lib/store.js`, and the #256 adoption path in `lib/approvalGate.js`. Clarify a stable job/attempt audit identity and how to confirm a lost write acknowledgement. The job remains recoverable and records any audit obligation durably before further work or a terminal transition. An unconfirmed audit blocks only that job with bounded retry, and repeated audit failures must leave other eligible jobs claimable. Cover last attempt, stale owner, pre-write and post-commit failures, restart, and a switch or Re-run while the audit is owed. Specify the behavior for permanently invalid tenant attribution and require evidence before treating any remaining retry loop as a separate bug.

| New test | AC | Scenario and assertions |
| --- | --- | --- |
| Unit in `test/ma15-durable-triggers.test.js` | AC1–AC3 | Exercise the abandoned-attempt or owed-audit transition with a deterministic clock. Check stable per-attempt keys, a retry time in the future, and correct attempt accounting and lease ownership. |
| Integration in `test/ma15-recovery.test.js` | AC1–AC3 | Expire a real lease on SQLite and PostgreSQL, fail the audit append before commit and in a separate case lose the acknowledgement after commit, then recover with a second store/worker. Verify durable audit precedes advancement, one event per owed attempt, no duplicate proposal or unexpected model call, and progress for an independent job. |
| E2E in `test/ma15-durable-triggers-e2e.test.js` | AC1–AC3 | Start the server worker on a fixture with an abandoned lease and inject a scoped audit write failure. Observe the affected job waiting, a control visit drafting, then the original job recovering after the fault clears. Verify final job, audit, and proposal state through the app or fixture store. |

**Red target.** The abandoned job advances or invokes new work after the required audit fails. Recovery on the green run must also satisfy #256's no-duplicate invariant and keep switch admission in force for fresh work.

### #258 · Make an authorized staff Re-run eligible immediately

Acceptance criteria from [#258](https://github.com/jbaker7989/VetManagementService/issues/258).

- **AC1.** An authorized explicit Re-run promptly makes the chosen agent/visit eligible and supersedes its prior pending draft as specified in [#57](https://github.com/jbaker7989/VetManagementService/issues/57).
- **AC2.** Duplicate clicks are idempotent. Global and clinic switches remain effective.
- **AC3.** Add unit, real-store integration, and normal HTTP E2E coverage for deferred-to-immediate, duplicate clicks, and disabled-agent behavior.

**Areas and decisions.** Use `POST /api/visits/:id/agent-runs` in `server.js`, `request` and `rerunPatch` in `lib/agents/jobs.js`, its durable state/clock, and supersession via `lib/approvalGate.js`. Use #261's switch and #257's audit contracts. Define the transaction boundary for deduplicating overlapping clicks, the behavior when a worker already holds a lease, and when a later explicit request counts as new. Advance a future retry deadline on the selected eligible job. Keep existing attempt limits, ensure owed audits are settled before execution, and continue to respect provider availability. Cover queued backoff and deferred jobs, a changed source record, off and paused states, the global kill switch (`VET_AGENTS_KILL_SWITCH`), unauthorized staff, and a second visit or agent as a control.

| New test | AC | Scenario and assertions |
| --- | --- | --- |
| Unit in `test/ma15-durable-triggers.test.js` | AC1–AC3 | With fixed time, verify the Re-run decision makes an eligible queued/deferred job due, preserves attempt/audit state, and gives disabled, held, or still-running jobs their specified outcomes. |
| Integration in `test/ma15-recovery.test.js` or `test/ma16-ma15-integration.test.js` | AC1–AC3 | With real SQLite and PostgreSQL connections, race two staff requests while a retry is waiting. Without moving time past the original deadline, assert one eligible job ID and one replacement pending draft after processing. Verify clinic off/paused and global off refuse Re-run without changing waiting work, and ordinary pause/resume retains backoff. |
| E2E in `test/ma15-durable-triggers-e2e.test.js` | AC1–AC3 | Use authenticated concurrent `POST /api/visits/:id/agent-runs` calls, then the normal worker and draft view. Assert `202` responses identify the same job and one new pending draft supersedes the previous one. Exercise clinic and global switch denials (`409`) with no new model call. |

**Red target.** A prior deadline survives an authorized Re-run and leaves the job ineligible with the clock still before that deadline. Assert both scheduling and the visible result. Verify that overlapping clicks cannot enqueue two jobs even when there is no reusable row, and cover an intentional later Re-run as a positive control.

## Validation commands

Use Node 24 and run from the repository root of the candidate worktree. The commands below follow the current `package.json` and CI scripts. The named MA-14/15/16 files come from the feature refs above and are the planned locations for the new cases. A command that references an absent story suite signals an incomplete feature base. Run focused tests first, then the full matrix on a quiet host. Keep heavy PostgreSQL, Docker, browser, and replay runs serial when they share resources.

**Paid or live model evaluations are prohibited throughout both rounds, including CI and reviewer runs.** Use scripted model fixtures and the checked-in replay recordings. Run from a test environment without provider credentials, model login state, or a production `.env`. Do not run `test:eval` without `--replay`, `eval:record`, or provider-backed E2E. A fixture that requires a live provider is a blocker for this Run.

```sh
node --version
npm --version
npm ci
git diff --check
env -u VET_PG_TEST_URL -u VET_PG_TEST_CONTAINER npm test
```

Use a disposable PostgreSQL 16 fixture, with a free loopback port and an isolated container per simultaneous worker. Example for the coordinator's serial validation, using the same TLS setup as `.github/workflows/ci.yml` after `pg_isready` succeeds. The password below is for this disposable local container.

```sh
docker run --rm -d --name vet-bug-rounds-pg -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=postgres-test-only postgres:16
docker exec vet-bug-rounds-pg pg_isready -U postgres
docker exec vet-bug-rounds-pg psql -U postgres -v ON_ERROR_STOP=1 \
  -c "ALTER SYSTEM SET ssl_cert_file = '/etc/ssl/certs/ssl-cert-snakeoil.pem'" \
  -c "ALTER SYSTEM SET ssl_key_file = '/etc/ssl/private/ssl-cert-snakeoil.key'" \
  -c "ALTER SYSTEM SET ssl = 'on'" -c 'SELECT pg_reload_conf()'
export VET_PG_TEST_URL=postgres://postgres:postgres-test-only@127.0.0.1:55432/postgres
export VET_PG_TEST_CONTAINER=vet-bug-rounds-pg
```

Run the applicable focused blocks for story red, green, and refactor. Run all four blocks on each integrated round candidate, including Round 1 regressions in Round 2. Cases for #255, #257, and #258 enter the shared files in their assigned round. Set the PostgreSQL variables for focused real-store checks and verify execution of each required backend from the report.

```sh
# Handoff and schema regressions for #254 and #255
node --test test/agent-handoff-unit.test.js test/agent-handoff-integration.test.js \
  test/agent-handoff-e2e.test.js test/pg-migration-order.test.js

# Proposal, audit, and Re-run regressions for #256, #257, and #258
node --test test/ma15-durable-triggers.test.js test/ma15-recovery.test.js \
  test/ma15-durable-triggers-e2e.test.js test/ma-autonomy-e2e.test.js \
  test/ha09-provider-outage-unit.test.js test/ha09-provider-outage-integration.test.js \
  test/ha09-provider-outage-e2e.test.js

# Switch paging, normal HTTP, and cross-feature behavior for #261
node --test test/ma16-switch-paging-unit.test.js test/ma16-switch-paging-integration.test.js \
  test/ma16-switch-paging-e2e.test.js test/ma16-switches-unit.test.js \
  test/ma16-switches-integration.test.js test/ma16-switches-e2e.test.js \
  test/ma16-switches-teardown.test.js test/ma16-ma15-integration.test.js

# Authority contracts and shared state
node --test test/storage-contract.test.js test/postgres-authority.test.js \
  test/durable-state-unit.test.js test/durable-state-integration.test.js \
  test/durable-state-replicas-e2e.test.js
```

Run the following after the focused passes on each integrated round. With `VET_PG_TEST_URL` set, `test:storage-guard` runs the full Node suite with the PostgreSQL variants and verifies filesystem writes. `RELEASE_BASE_SHA` is the coordinator's pinned shipped baseline for the previous-release test. Set `QA_CHROME` to an installed Chrome or Chromium executable and record its version. The archive suite starts its own local provider fixture with synthetic credentials.

```sh
npm run test:storage-guard
bash scripts/compat-previous-release.sh "$RELEASE_BASE_SHA"
node scripts/audit-gate.js
npm run test:docker
npm run test:archive
QA_CHROME="$QA_CHROME" npm run test:browser
VET_EVAL_API_KEY='' npm run test:eval -- --replay
VET_EVAL_API_KEY='' npm run test:eval -- --suite rx --replay
git diff --check "$ROUND_BASE_REF" HEAD
```

Run `docker stop vet-bug-rounds-pg` when finished with that fixture and unset its test environment variables. SQLite-only runs can have documented PostgreSQL skips. The required backend cases must execute in the configured runs. Missing Chrome, PostgreSQL, or Docker and unexplained failures or skips leave the applicable validation pending. If host contention affects a result, retain the original logs, compare with the pinned baseline, and rerun the affected checks on a quiet host. The previous Round 17 browser and MA-16 HTTP failures specifically need fresh evidence.

## Round gates and publication

For each round, the coordinator integrates local story commits and pins a candidate SHA. Run the gate on that exact SHA. `ROUND_BASE_REF` identifies a local ref pinned to the round's starting commit. Run `codex review --base "$ROUND_BASE_REF"` in the candidate checkout for an independent diff review, or assign an independent Codex reviewer the same pinned range and ACs. Record the review findings and any fix and revalidation SHAs.

| Gate | Round 1 | Round 2 |
| --- | --- | --- |
| Codex validation | Verify #254 snapshot and persisted attribution, #256 proposal/event crash with no second model call, and #261 multipage transitions and both switch/claim orderings. Independently execute the focused and full validation sets. Compare the schema against the shipped baseline. | Verify #255 missing/mismatched/same-clinic identity outcomes, #257 audit failure and eventual one-event recovery with unrelated progress, and #258 concurrent clicks, prompt scheduling, supersession, and both switches. Independently execute the focused and full sets, including all Round 1 regressions. |
| Independent review | Review the AC traces and evidence for all three stories and inspect authorization, durable crash boundaries, transactional switch audit counts, and migration compatibility. Resolve every confirmed gate-blocking finding and repeat Codex validation and review on the new candidate. | Review AC traces across the integrated handoff, worker recovery, switch, and Re-run paths. Verify that audit debt, proposal adoption, and switch admission are compatible when retries overlap. Resolve every confirmed gate-blocking finding and repeat Codex validation and review on the new candidate. |
| Exit | Signed-off Round 1 SHA, all new tests passing, and issue/PR evidence reconciled. Pin that SHA as Round 2's base. | Signed-off Round 2 SHA, all six stories' new tests passing, and an evidence index tying each AC, issue, commit, and review to the validated SHA. |

**Issue status.** At dispatch, recheck each issue with `gh issue view <number> --repo jbaker7989/VetManagementService --json state,updatedAt,assignees,body,url`. Track In progress, Validation, Review, and Ready in the Run. Keep GitHub issues open through local integration, validation, and review. If an issue's AC or state changes, reconcile the scope and evidence with the coordinator before marking the story ready. After authorized publication, record the PR, validated SHA, AC results, and any follow-ups through the authorized tracking workflow. Mark Done or close only when the reviewed fix is merged and required checks are green, or when the repository's approved closing-link workflow does so on merge.

**Commit and push gate.** Local red checkpoints and local story commits establish provenance. Only advance the round's integration branch to publication after converge, clean diffs, Codex validation, and independent review. Include the AC/test mapping and test results in the round record. Any subsequent change to code, fixtures, or merge base invalidates the affected evidence and requires revalidation before advancing. With push authorization, publish only the reviewed integration SHA to the agreed branch, verify it with `git ls-remote --heads origin "refs/heads/$ROUND_BRANCH"`, and confirm the PR head and required CI results with `gh pr view <number> --json headRefOid,statusCheckRollup` and `gh pr checks <number> --required`. Keep merge authorization separate.

**CI evaluation gate.** Before a later push that updates a PR or before opening one, inspect the complete diff against its actual target, including prerequisites. The current PR CI can run live evaluations when path filters match and the repository has `VET_EVAL_API_KEY`. The historical feature stack touches `lib/agentSession.js`, `lib/rx/enablement.js`, and `lib/rxAgent.js`, so both filters can match. Use the current workflow's path lists to check the candidate.

```sh
git diff --name-only "${ROUND_PR_BASE_SHA}...HEAD" -- \
  lib/agentSession.js lib/tools.js lib/schema.js agent-home/brain/ \
  lib/rx/ lib/rxAgent.js agent-home/agents/rx-recommendation/ eval/rx/
```

If a live condition could be true, hold publication until the coordinator has verified a deterministic-only CI route that preserves the required checks. Do not assume that credentials are absent or that draft PRs skip those steps. Record that live steps were excluded and the deterministic required checks ran before declaring a published round complete.

## Filing follow-up bugs

During each round, capture suspicious results in the Run. File a GitHub issue only after confirming an observable defect against a pinned SHA with a repeatable fixture or deterministic failure evidence and verifying it is distinct from current scope and existing reports. Use an isolated rerun, a baseline comparison, and concrete expected versus actual behavior to distinguish a product or test defect from an environment failure. Confirm a timing defect with evidence of the faulty timing or lifecycle behavior. Treat an unexamined timeout as an observation. Compare root cause and affected contract across all six issues, their parents, and related open or closed issues and PRs. Search by symptom, component, and representative error terms.

```sh
gh search issues '<symptom or component>' --repo jbaker7989/VetManagementService --match title,body,comments
gh search prs '<symptom or component>' --repo jbaker7989/VetManagementService --match title,body
```

Link duplicates to the existing item in the Run. Keep unconfirmed findings in the evidence log. If filing is authorized and a defect is confirmed and distinct, create one issue with the affected SHA and environment, sanitized reproduction, expected and actual behavior, supporting evidence, and testable ACs. Keep unrelated fixes out of the active round. A failure of an in-scope AC stays on that story and blocks its gate.

This planning task ends with one local commit containing this file. Story work, GitHub issue changes, and remote publication require a later dispatch.
