# VetScribe development plan for round 12

**Base** `origin/main` at `57f4870f3221d63f38a42d64e9292ac9a0393a97` · **Scope** Three development stories and two bug stories · **Estimate** 13 points

The [gap analysis](gap-analysis-2026-12-25.md) puts #207 before clinic data and #179 and #186 before a second replica. Round 11 completed #178, which unblocks #179. Starting metrics now also gives #188 a source for alerts. The bugs address a potential record overwrite and an approval test that failed under load in round 10. This is a parallel batch, with one Claude developer per item and Codex responsible for independent acceptance and GitHub delivery.

| Issue | Priority | Points | Working area |
| --- | --- | ---: | --- |
| [#207](https://github.com/jbaker7989/VetManagementService/issues/207) Remove unwired agent skills | P1 | 2 | Agent capabilities and delivery documentation |
| [#179](https://github.com/jbaker7989/VetManagementService/issues/179) Coordinate scheduled work across replicas | P1 | 3 | Scheduler, storage, startup and shutdown |
| [#186](https://github.com/jbaker7989/VetManagementService/issues/186) Service and background-work metrics | P1 | 5 | Metrics, authentication and runtime instrumentation |
| [#151](https://github.com/jbaker7989/VetManagementService/issues/151) Detect same-millisecond edits at approval | P2 | 2 | Protected revision version and approval transaction |
| [#217](https://github.com/jbaker7989/VetManagementService/issues/217) Remove wall-clock timing from approval regression | P2 | 1 | Durable-state tests and repeatable load check |

## Workflow and handoff

1. Start each item in an isolated worktree at the pinned base. Read `AGENTS.md`, the constitution, the live issue and the section below. Use synthetic fixtures and isolated databases. CI or local replays provide model output.
2. Run the Spec Kit workflow for each issue. Capture the issue's acceptance criteria verbatim or with a traceable AC identifier in `specs/<number>-<slug>/spec.md`. Resolve ambiguities in a clarification record, document the design and interfaces in `plan.md`, run the acceptance checklist and cross-artifact analysis, and map targeted unit, integration and end-to-end tests in `tasks.md`. Record convergence and any unresolved criteria in `converge.md`.
3. Write the tests before production changes. For a bug, start by reproducing the reported failure under controlled ordering. Run the targeted tests and record intended failures in `evidence/red.log`. Implement the smallest coherent change, rerun, refactor and record sanitized green evidence with commands and pass counts.
4. Claude returns its commit, acceptance matrix, verification results and findings. Codex integrates #179, #186, #151, #217 and #207, in that order. #179 owns the scheduled portion of `server.js`; #186 owns the metrics wiring and HTTP route. #151 owns approval version checks and related writes; #217 owns its test harness. Keep shared edits local and combine behavior during integration.

## #207 Remove unwired agent skills

- AC1. Delete both obsolete skill directories. Remove their README and runtime claims and record the release in the deprecation table. Check the shipped source, runtime loading paths and Docker context for obsolete skill metadata.
- AC2. Owner delivery remains a code-side outbox operation. Confirm the active clinic, intake and Rx agent capabilities have no email or fetch tool or skill. Reuse the outbox and its existing approval requirements. #165 tracks the remaining approved-reminder delivery work.
- AC3. Run the full clinical replay and record the baseline threshold and result. Run Rx replay too because this changes the shipped agent home.

| Test level | Assertions |
| --- | --- |
| Unit | Shipped skill and capability inventory omits both retired capabilities (AC1, AC2). |
| Integration | Build actual session resources and tool inventories for the relevant contexts, with fake providers, and verify that code-driven delivery remains behind the outbox boundary (AC1, AC2). |
| End-to-end | Exercise the normal application or CLI entry point and confirm synthetic owner delivery instructions cannot dispatch through the agent; verify the clinical replay passes (AC2, AC3). |

## #179 Coordinate scheduled work across replicas

- AC1. Put scheduled snapshots, periodic expired-work sweeps and catalog refresh checks behind distinct, clinic-scoped database lease names. Use database transaction time and adapter primitives to arbitrate eligible ticks. Define ownership, expiry, fencing and startup/shutdown behavior explicitly. Skipped ticks must produce no scheduled side effects. Keep readiness bootstrap and per-process catalog view synchronization functional on followers.
- AC2. Run three independent app instances against one PostgreSQL authority. Capture durable snapshot counts per interval and verify existing retention. Preserve the explicit shutdown snapshot behavior and distinguish its trigger in the assertions.
- AC3. Simulate a lost holder and prove another replica takes over within one interval. Include slow or paused holders, database errors, and the possibility of a stale holder returning after expiry. Keep claims durable and keep retry/effect boundaries explicit.

| Test level | Assertions |
| --- | --- |
| Unit | Lease/tick decisions at interval boundaries and expiry, including a stale owner (AC1, AC3). |
| Integration | Competing stores against the same authority on SQLite and PostgreSQL, with exactly one eligible owner and independent named work (AC1, AC3). |
| End-to-end | Three real app instances, snapshot retention, holder loss and takeover, with a check that surviving instances stay ready (AC2, AC3). |

## #186 Expose operational metrics

- AC1. Use Prometheus exposition unless an existing recorder offers a better project fit. Add a fail-closed scrape endpoint guarded by existing admin/operations authentication or a dedicated scrape credential. Document setup and disabled/unavailable semantics. Count HTTP requests and status by registered route template, include latency, PostgreSQL pool state and serialization retries, and expose approval depth and oldest age, job states, provider attempts by agent with latency/tokens/measured cost, archive backlog, and catalog/snapshot age. Derive durable gauges from clinic authority state using bounded queries and timeouts. Document metrics that lack a value, for example when provider pricing or storage is unavailable.
- AC2. Build all label values from controlled vocabularies. Unknown routes get a fixed bucket, and identities, raw paths, query strings, prompts, record values and exception text stay out of exposition. Verify negative cases using synthetic identifiers and malformed requests.

| Test level | Assertions |
| --- | --- |
| Unit | Labels remain bounded, and exposition distinguishes a measured zero from a missing observation (AC1, AC2). |
| Integration | Generate real HTTP, database, queue and fake-provider activity; verify values and denial for unauthorized requests (AC1, AC2). |
| End-to-end | Start the app, perform a normal request/workflow, and scrape as an operator. Check expected metric families, representative nonzero values and absence of synthetic identifiers (AC1, AC2). |

## #151 Detect same-millisecond edits at approval

- AC1. Capture the latest protected revision sequence with the proposal's source record and compare it in the save transaction. Handle patient and visit targets and any composite target that has a stale check today. Preserve the append-only rule and its current validation. A conflict must leave the newer record and audit history intact.
- AC2. Preserve the existing `updatedAt` fallback for pending rows without a revision version. Cover records imported or created before the sequence was available. Keep the on-disk change additive and verify pending proposals across restarts.
- AC3. Freeze the save timestamp and perform two edits of one record. A proposal based on the earlier edit must conflict, even though its timestamp matches the newer edit. Verify on both authorities.

| Test level | Assertions |
| --- | --- |
| Unit | Compare the new sequence shape with legacy timestamp-only proposals and protect the append-only rule (AC1, AC2). |
| Integration | Real SQLite and PostgreSQL transactions with equal save timestamps, a concurrent write, and durable legacy rows (AC1–AC3). |
| End-to-end | Submit and approve a proposal using the normal HTTP workflow; verify conflict status, unchanged newer values and a single terminal outcome (AC1, AC3). |

## #217 Remove timing from the durable-state regression

- AC1. Replace timing slack with recorded/settled barriers and deterministic expiry. Use injected time where supported, or seed the durable expiry against transaction time where required. Force the old ordering failure in red evidence rather than depending on machine load.
- AC2. Retain both checks: two processes cannot settle one proposal, and concurrent or repeated sweeps record one terminal expiration. Assert durable state and terminal audit counts.
- AC3. Run 200 consecutive trials for each authority under CPU load. Report exact commands, counts and resource settings. Give each trial its own fixtures and preserve the first failure.
- AC4. Audit all `test/durable-state-*.test.js` sleeps for timing-window dependence. Replace vulnerable waits with observable state transitions and record why any remaining waits are safe.

| Test level | Assertions |
| --- | --- |
| Unit | An expiry fixture or clock boundary proves deterministic pending-to-expired behavior (AC1). |
| Integration | Two stores sharing real SQLite and PostgreSQL authorities settle and expire exactly once (AC2, AC3). |
| End-to-end | A normal HTTP approval path backed by durable state produces the expected settled/expired result under controlled ordering (AC2, AC4). |

## Independent verification and GitHub delivery

- Codex reviews each diff and spec against the current issue, then runs the targeted test suites against the integrated head. Check lease expiry and fencing, per-replica readiness, scrape authorization and data minimization, stale conflict and legacy proposal compatibility, and the expiry harness under contention. Check that test assertions fail when the relevant fix is absent.
- Run `npm ci`, `npm test` with and without PostgreSQL, both eval replays, browser, Docker and archive suites, `node scripts/audit-gate.js`, and `git diff --check origin/main...HEAD`. Record the command, exact candidate, counts and any skips or unavailable dependencies. A missing mandatory story check leaves its issue open.
- Send story regressions back to the owning Claude worker and retest on the integrated branch. Deduplicate separate findings against open issues, then file confirmed defects or uncovered edge cases with synthetic reproduction or precise code evidence, impact and testable acceptance criteria.
- Commit the plan, story work and verification evidence to the integration branch. Push to GitHub, open a PR against `main`, and verify CI on the exact head. Complete each issue with the AC-to-test evidence after its checks pass and its changes land. Record delivery and follow-up links in the results.

## Results

All five Claude branches were integrated and accepted by Codex. The release candidate `7ca7005` passed 60 focused tests, 1,616 tests with PostgreSQL and 1,502 tests without PostgreSQL. The browser suite passed 60 tests, Docker 29 and archive 17. Both eval replays and the audit, workflow and diff checks passed. The #217 worker recorded 200 consecutive stress trials per authority. [Independent convergence and acceptance evidence](../../../specs/round-12-validation/converge.md)

The initial simultaneous broad runs showed timing failures under load. The PostgreSQL, SQLite and browser suites passed when rerun separately on the same candidate.

Codex filed [#231](https://github.com/jbaker7989/VetManagementService/issues/231), [#232](https://github.com/jbaker7989/VetManagementService/issues/232), [#233](https://github.com/jbaker7989/VetManagementService/issues/233) and [#234](https://github.com/jbaker7989/VetManagementService/issues/234) for confirmed findings.
