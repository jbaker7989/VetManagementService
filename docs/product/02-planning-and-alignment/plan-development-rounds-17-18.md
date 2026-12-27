# Development plan: rounds 17 and 18

**Repository:** `jbaker7989/VetManagementService`  
**Planning baseline:** `main` at `397714a920df3404a85d5dd68721f232e0079c53` (round 16 PR #253 remains a separate pending change at planning time)  
**Workflow:** GitHub Spec Kit and test-driven development, per `.specify/memory/constitution.md`  
**Delivery:** Claude implements each issue in an isolated Orca worktree; Codex integrates, runs tests, reviews changes, and records evidence.

## Goals and selection

Two consecutive rounds are planned, each with three feature stories and two bug stories.

| Round | Feature stories | Bug stories | Dependency note |
| --- | --- | --- | --- |
| 17 | #56 allowed agent pairs; #57 durable triggers; #58 clinic switches | #241 archive/PostgreSQL fixture teardown; #243 browser launch flake | All feature stories depend on completed registry story #55. #57 and #58 are independent of each other in product behavior but touch orchestration paths; separate worktrees and sequential integration are required. |
| 18 | #59 budgets/usage; #60 billing draft agent; #61 clinical summary agent | #242 HA-03 teardown timing; #248 usable snapshot freshness | #60 and #61 require #57. #59 requires #55. The #242 fixture change may share helpers with #241, so round 17 must be integrated first. |

Issues #62 and #63 remain queued after these rounds. New bugs found during validation are filed as separate issues and linked from the round's convergence record; they do not silently expand an implementation story.

## Cross-story engineering gates

For every one of the ten issues:

1. Read the issue and constitution. In a clean story worktree, run Spec Kit `specify`, `clarify`, `checklist`, `plan`, `tasks`, `analyze`, and `converge` using the repository's supported commands. Commit `spec.md`, `plan.md`, `tasks.md`, and evidence with the implementation.
2. Map each acceptance criterion to a test and implementation task. Add at least three distinct tests: one unit, one integration against the real project boundary, and one end-to-end through the usual entry point. Put these in the story tasks before implementation.
3. For each behavior, add the test first and run it against the unmodified implementation. Record that it fails for the intended defect or missing behavior. Then implement, rerun focused tests, and refactor with tests green.
4. Keep test fixtures synthetic. Do not send patient, owner, or clinic data to model providers or logs. Preserve human approval boundaries, deterministic safety checks, audit identity, and tenant isolation.
5. Commit on the issue branch only after story-level checks pass. Include issue number in commit/PR; do not mark the issue complete until Codex independently validates it and the exact integrated PR revision passes CI.

## Round 17 story plans

### #56 — MA-14 allowed agent pairs, depth limit, and loop prevention

**Outcome:** callers can invoke only registry-authorized callees; chains are bounded, attributable, auditable, and unable to cycle. Existing clinic↔Rx behavior remains compatible.

**Acceptance/test mapping**

| Acceptance | Implementation and required tests |
| --- | --- |
| Registry allowlist is authoritative; denied calls are refused and audited. | Unit: allowed/denied pair authorization. Integration: tool router + persisted audit/A2A record. E2E: normal agent entry attempts an unlisted pair and gets safe refusal plus audit evidence. |
| Max depth is two; cycles are refused even when pairs are individually allowed. | Unit: depth boundary and cycle detection, including depth 0/1/2/3. Integration: multi-hop run through registry and A2A persistence. E2E: supported two-hop call succeeds and a cycle attempt is visibly rejected. |
| Every hop carries parent ID, depth, trusted initiator, and run ID; callee cannot gain permission. | Unit: envelope propagation and permission intersection. Integration: persisted parent/child chain and actor linkage. E2E: viewer/normal user path displays the bounded tree without elevating permissions. |
| Per-hop timeout and whole-run budget are honored. | Unit: deterministic timeout and budget decisions. Integration: controlled callee timeout and run-budget boundary. E2E: normal orchestration returns bounded safe failure and records the timed-out hop. |

**Likely files:** `lib/agentRegistry.js`, agent routing/session modules, `lib/agentMessages.js` or equivalent, A2A viewer, and `test/` plus browser tests. Confirm actual files in Spec Kit plan; avoid duplicating the future #59 budget accounting API.

**Risks/edges:** unknown agent IDs, self-calls, duplicate hop IDs, replayed parent IDs, missing initiator, cross-clinic caller/callee, timeout races, malformed depth, an exception after a parent log write, and old persisted messages with no parent/depth. Fail closed for new invocation authorization and render legacy history safely.

### #57 — MA-15 durable event triggers and on-demand re-run

**Outcome:** visit-close and follow-up events enqueue idempotent durable agent jobs atomically; leased workers produce reviewable proposals; staff can re-run and inspect bounded retries.

**Acceptance/test mapping**

| Acceptance | Implementation and required tests |
| --- | --- |
| `visit.closed` and `followup.scheduled` enqueue an idempotent `(event, agent)` job in the same transaction as source change. | Unit: idempotency key/event validation. Integration: real datastore transaction, rollback and duplicate event. E2E: close a visit / schedule follow-up via normal route and verify one durable job. |
| Worker claims lease and creates one tagged proposal across crash/restart. | Unit: claim/lease state machine. Integration: two workers competing and restart after claim/output boundary. E2E: run worker through normal configured entry, see a proposal with source event and agent. |
| Staff re-run supersedes prior pending draft for that agent/visit. | Unit: supersession selection. Integration: persisted prior/new proposals and unrelated agent isolation. E2E: click/use normal re-run action twice and verify one current pending draft. |
| Failures use bounded backoff, stop after 3 attempts, show re-run status, and audit each attempt. | Unit: retry schedule and terminal state. Integration: injected failures with persisted attempts/audit. E2E: UI/API shows failed state after third attempt and re-run can recover. |
| Disabled agent events are recorded but not executed. | Unit: switch gate. Integration: job/event persisted with no execution. E2E: normal event with disabled specialist creates no proposal and exposes a safe status. |

**Likely files:** event/job persistence and migrations, leases/outbox patterns, worker entrypoint, approval queue, visit/follow-up handlers and UI. Confirm transaction support for SQLite and PostgreSQL.

**Risks/edges:** dedupe under concurrent insert, at-least-once worker delivery, lease expiry while model call is running, proposal saved but ack lost, event commits with disabled agent, retry clock skew, cancellation, cross-clinic event leakage, and process shutdown during commit. Model output must remain a proposal awaiting human decision.

### #58 — MA-16 per-clinic switches and global kill switch

**Outcome:** admins can read and change each agent's `off/on/paused` state; the gate is enforced server-side on all entry paths and audited with actor and reason.

**Acceptance/test mapping**

| Acceptance | Implementation and required tests |
| --- | --- |
| Admin UI/API can inspect and set state with actor and reason audit. | Unit: transition validation and required reason. Integration: authenticated admin mutation and durable audit. E2E: admin changes state and sees updated switch. |
| Off blocks new work and cancels queued work; in-flight work completes marked as started before disable. | Unit: state gate and queued/in-flight classification. Integration: race disable against queued and running jobs. E2E: disable agent, invoke normal route, receive 409 and see no new run. |
| Global environment kill switch overrides per-clinic setting for non-clinic agents. | Unit: precedence matrix. Integration: configured app with kill switch and clinic setting both states. E2E: production-shaped startup with kill switch refuses agent entry. |
| UI hides disabled-agent actions; API returns 409 `agent disabled`. | Unit: response contract. Integration: API state and registry source match. E2E: browser visibility and direct API bypass both verified. |

**Likely files:** registry/settings persistence or config, admin routes/UI, run admission points, event worker gates, audit, and tests. Ensure defaults do not enable agents for clinics without explicit configuration.

**Risks/edges:** unknown state, unauthorized admin, missing reason, switch update race with job claim, stale UI, kill-switch env parsing, paused versus off semantics, feature/eval gate conflict, and already-running model requests. Never claim an in-flight request was canceled if it cannot safely be interrupted.

### #241 — Stabilize snapshots-archive PostgreSQL E2E teardown

**Outcome:** teardown waits for database backends to leave before forced drop and suppresses late pool errors only during shutdown. Inspect matching HA-02/HA-03 fixtures and fix repeated pattern in this story.

**Acceptance/test mapping:** unit test proves a late error after pool end is handled without uncaught exception; integration test exercises the real PostgreSQL fixture and bounded `pg_stat_activity` drain; E2E stress runs the archive test against PostgreSQL for 15 consecutive runs with zero failures. Keep error listeners active while live and time-bound the drain.

**Edges:** pool shutdown rejection, live connection failure propagation, drain timeout, concurrent test databases, fixture cleanup after test assertion failure, and PostgreSQL permission differences. Record exact DB version, command, and stress evidence.

### #243 — Stabilize browser suite headless Chrome launches

**Outcome:** full browser suite completes reliably under parallel launch pressure using a deterministic concurrency or shared-browser strategy, not a blind timeout increase.

**Acceptance/test mapping:** unit test for runner concurrency/configuration; integration test exercises the actual browser launcher under simultaneous test-file demand; E2E runs all browser tests 20 consecutive times with zero failures and captures command/machine. Keep test isolation and meaningful timeouts.

**Edges:** Chrome process cleanup after timeout, port/profile collisions, macOS process startup pressure, hung dump, test retries masking failure, and failure attribution. Do not mark a test green solely due to an automatic retry.

## Round 18 story plans

### #59 — MA-17 run budgets, cost, and latency tracking

**Outcome:** model usage and duration are recorded as numeric metadata; deterministic per-run caps stop work; an admin summary supports operations; daily clinic caps pause non-essential agents.

**Acceptance/test mapping**

| Acceptance | Implementation and required tests |
| --- | --- |
| Record model, input/output tokens, estimated cost, and wall time without content. | Unit: usage normalization, missing/invalid/zero fields. Integration: provider response through durable workflow audit. E2E: normal agent run yields numeric metadata and no prompt/response text. |
| Enforce registry token/time caps and log budget exceeded in A2A history. | Unit: each cap boundary and unknown usage. Integration: provider stub over cap stops before another hop/tool and persists result. E2E: normal run exceeds cap with safe user status and audit evidence. |
| Admin summary shows runs, failure rate, p50/p95 latency, and daily cost per agent. | Unit: aggregation and percentile calculations. Integration: tenant-scoped query across persisted rows. E2E: admin page/API displays known synthetic sample aggregates. |
| Daily per-clinic cap pauses non-essential agents and alerts admin. | Unit: cap and reset boundary. Integration: concurrent spend updates cannot overshoot admission decision. E2E: hit synthetic cap, verify non-essential run is paused and admin alert appears. |

**Likely files:** provider usage extraction, run telemetry persistence/schema, registry settings, A2A audit metadata, aggregation route/UI. Reuse #56 budget propagation; keep monetary arithmetic integer or decimal-safe and disclose estimated costs as estimates.

**Risks/edges:** providers omit or rename usage, cached tokens, unknown model pricing, retry double counts, concurrent clinic spend, midnight/time-zone boundaries, malformed pricing config, zero-token local providers, and model/provider changes within a run. Missing cost must not be represented as zero.

### #60 — MA-18 billing and coding draft agent

**Outcome:** a configured fee schedule and agent proposal produce typed bill lines backed by visit evidence; code supplies descriptions/prices/totals; staff approve the draft.

**Acceptance/test mapping:** unit tests for fee schedule validation, evidence references, typed line construction, and whole-cent math; integration tests read visit/medication entries and fee schedule through real storage and reject unsupported service codes; E2E test closes a synthetic visit, observes draft bill preview, confirms no agent-supplied price reaches persisted totals, and leaves final approval to staff. Add at least 15 eval cases and thresholds for missed/duplicate services, missing vet fee, and legacy untyped bills as specified in issue.

**Likely files:** fee schedule schema/admin route, billing mapping/validation, MA-15 trigger integration, approval card/queue, eval fixtures. Use `lib/billing.js` for all charge math; no model-provided amounts.

**Risks/edges:** duplicate treatments, repeated medications, quantity, ambiguous or unmapped services, schedule version changing mid-run, cents conversion, absent schedule, legacy bill lines, agent hallucinated codes, and concurrent visit edits. Unmapped items become manual-review lines.

### #61 — MA-19 clinical summary and discharge notes agent

**Outcome:** an agent drafts structured owner-facing summary only from visit facts, code validates provenance and medication details, and veterinarian approval is required before saving/sending.

**Acceptance/test mapping:** unit tests for schema, provenance, medication/date/drug matching and readability rule; integration test loads synthetic record + medications and rejects fabricated details before queue insertion; E2E test uses normal close/re-run flow, displays safe summary draft, and proves it remains unsaved/unshared until veterinarian approval. Add at least 15 eval cases including injection records; fabrication threshold is 0%.

**Likely files:** agent definition/prompt, structured validator, proposal schema, review UI, eval fixtures, MA-15 integration. Keep model input to issue-approved redacted fields.

**Risks/edges:** injection versus take-home medication wording, conflicting or missing record fields, units/date normalization, diagnosis overstatement, invented warning signs, non-English text, readability score on short output, stale source record, and prompt injection in clinical notes. Reject or clearly omit unsupported statements; never auto-save/send.

### #242 — Stabilize HA-03 shutdown snapshot E2E under load

**Outcome:** replace sleep/timing assumptions with observable state or database clock and keep exactly one shutdown snapshot per replica.

**Acceptance/test mapping:** unit test exercises shutdown state machine and one-snapshot guard; integration test observes persisted shutdown snapshot with PostgreSQL clock/state; E2E test verifies exact count under controlled CPU load across 20 consecutive file runs. Record command and load.

**Edges:** shutdown hooks invoked twice, timer/worker overlap, slow DB commit, process signal ordering, load-induced assertion delay, and fixture cleanup. Reuse #241's safe pool-drain helper only if that issue established the shared contract and no competing duplicate helper is added.

### #248 — Snapshot freshness excludes quarantined snapshots

**Outcome:** metrics freshness uses the newest restore-eligible snapshot; no usable snapshot remains distinct from source failure and triggers documented alert behavior.

**Acceptance/test mapping:** unit test selects among mixed/all-quarantined/recovered metadata; integration test uses the normal authority + metrics collector with real quarantine transitions; E2E test scrapes production-shaped metrics and asserts eligible age/source status and alert series. Update alert docs and test no-usable-snapshot behavior.

**Edges:** same-timestamp rows, null/invalid timestamps, quarantine removal, restored snapshot eligibility, all rows quarantined, authority unavailable, and stale alert transitions. Do not report age zero when no usable snapshot exists.

## Parallel delivery and integration sequence

1. Codex owns the plan, worktree/branch integration, validation, independent bug hunt, and final GitHub reconciliation.
2. Start Claude workers for round 17 #56, #57, #58, #241, #243 in isolated Orca worktrees (maximum four active, start the fifth as a worker settles). Each worker reads this plan and its GitHub issue, performs Spec Kit and red/green TDD, commits its branch, and reports exact commands/results and SHA.
3. Codex reviews every branch for correctness, security, privacy, tenant boundaries, race conditions, migrations, and test quality. Codex executes focused suites and the relevant full suite. Resolve review findings with Claude follow-up work before merging.
4. Integrate round 17 branches one at a time in dependency order (#56, #58, #57, then bugs) or documented compatible order. Run the complete repository test matrix and create a round PR. Do not close issues until CI is green on exact PR head or merge commit and accepted evidence is attached.
5. Only after round 17 is merged, dispatch round 18 in parallel (#59, #60, #61, #242, #248), rebasing/creating worktrees on the merged head. Follow the same red/green, review, convergence, full-suite, PR/CI, merge, and issue-close gates.
6. Every newly discovered reproducible bug/edge case gets a separate GitHub bug issue with synthetic reproduction, impact, acceptance criteria, and unit/integration/E2E expectations. Link it in `specs/round-17-validation/converge.md` or `specs/round-18-validation/converge.md`; fix it in the current PR only when bounded and compatible with the approved stories, otherwise leave it as a tracked follow-up.

## Completion and issue updates

An issue can be marked complete only when its Spec Kit artifacts are aligned, all acceptance criteria have mapped passing evidence, the unit/integration/E2E tests introduced for that story pass, Codex review has no unresolved blocker, relevant full suites pass, and CI is green for the exact revision. The round PR must include story evidence and link every included issue. Close each story with a factual test/PR comment and check the corresponding epic checklist when applicable. Keep newly filed findings open unless fixed and validated in the same delivery.

If external CI, PostgreSQL, browser runtime, model credentials, or permissions prevent a gate, record the precise blocker and leave the affected issue open. Do not claim completion based on local partial success.
