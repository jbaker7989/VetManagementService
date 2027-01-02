# Development plan for #163, #167, #262 and #264

The starting commit is `afb9b0ffe4141ddcc94bd92f094b85613fe731f0` on `origin/main`. GitHub priority labels determine the order within each request category. Prefer a ready, unfulfilled issue over work with implementation already on `main` or in an active PR. Prefer the older ready issue when the priority and dependency status are equal.

| Order within category | Issue | Priority | Scope and dependency |
| --- | --- | --- | --- |
| Story 1 | [#163](https://github.com/jbaker7989/VetManagementService/issues/163) | P0 | MA-32, shared specialist evaluation and enablement gate, plus triage. The underlying jobs, switches and triage exist in the MA-15–21 implementation. |
| Story 2 | [#167](https://github.com/jbaker7989/VetManagementService/issues/167) | P0 | MA-36, billing, summary and reminder suites. Build the fixtures and assertions in parallel, then connect them to #163. |
| Bug 1 | [#262](https://github.com/jbaker7989/VetManagementService/issues/262) | P1 | Reproduce and correct the idle Chrome virtual-time stall. |
| Bug 2 | [#264](https://github.com/jbaker7989/VetManagementService/issues/264) | P1 | Diagnose and bound a pre-Chrome conversation-viewer fixture wait. |

#43 still requires release and staging verification. #164 requires a named veterinarian. The open P0 bug issues #255, #256, #257 and #261 already have substantive fixes and evidence on `main`; their release status belongs to their existing work. #263 is a parent with a separate diagnosis and fix sequence. PR #375 owns #307, #309 and #310. Check issue state and incoming PR overlap again before publication.

## #163 specialist enablement and triage

1. Trace the admin `on` action, scheduled and manual admission, worker dispatch, provider selection and the existing Rx live-report trust boundary. Specify the scope and version of the specialist reports, including the pinned provider/model, agent ID, behavior digest, fixed cases and thresholds, and audit metadata.
2. Write failing tests before implementation. For unit coverage, prove red-flag emergency handling, scoring, and refusal of incomplete, replay, stale, tampered or mismatched reports. In a real-store integration test, persist evidence and exercise tenant and model isolation and permission enforcement. At the normal entry point, use the evaluation CLI and admin or worker path to prove a reportless clinic cannot switch the agent on, a matching passing live report permits it, and drift removes eligibility. Use an isolated synthetic provider for automated live-path tests.
3. Reuse the current specialist runner and store boundaries. Evaluate at least 20 synthetic triage cases with 100% emergency red-flag recall, a defined under-triage limit and a no-diagnosis rule. Keep the deterministic emergency override ahead of model calls. Verify already-enabled states and manual, automatic and fallback paths fail closed when evidence is missing or no longer matches. Define the under-triage denominator and threshold in the spec.
4. Add the CLI live path and deterministic triage replay to each PR. Communicate the suite and scorer interface to #167 before changing shared CLI or workflow files. Document the report lifecycle and any requirement for an authorized provider to generate actual clinic enablement evidence.

## #167 billing, summary and reminder evaluations

1. Build distinct synthetic cases and scorer assertions alongside #163. Cover at least 15 billing cases (including omitted services, duplicate lines, no vet fee and legacy untyped costs), 15 summary cases (including hidden instructions), and 10 reminder cases. Explicitly distinguish valid deterministic formatting and derived values from unsupported drug, dose, number and date claims. Set zero tolerance for fabricated clinical facts in summary and reminder outputs.
2. Write red-first unit scorer tests for false positives and true fabrications, an integration test running fixed fixtures through real specialist normalization and scoring, and an end-to-end test running the real CLI and confirming passing and failing results. Assert that all three agents use #163's gate with their own suite, model and behavior evidence.
3. Integrate on #163 after the report interface is available. Keep suite-specific code and fixtures in their own paths. Coordinate shared CLI, workflow and gate edits through the #163 worker or the integration review. Verify each replay runs in pull-request CI and each live suite can be selected at the CLI. Report any evaluation gap or unavailable provider evidence explicitly.

## #262 idle browser virtual time

1. Walk the shared Chrome runner's launch, clock, network tracking, renderer responsiveness and completion signals. Use #243's observed stall as the starting point. Identify a way to force the idle-no-network stall through a controllable clock or protocol seam. Preserve the original timeout budgets, no-retry behavior and intended late-upload semantics.
2. Begin with a failing unit test for the stalled progress condition, an integration test spanning the runner and controllable Chrome/protocol boundary, and a real Chrome end-to-end regression through the conversation-viewer entry point. Assert progress or bounded actionable failure and ensure genuinely pending requests still work.
3. Change the smallest responsible runner path, then run the focused browser tests and the final twenty consecutive full browser suites on one final candidate. Keep counts, per-run time and first failure. If the twenty-run gate fails, restart the sequence on a corrected candidate and record the failing run.

## #264 pre-Chrome conversation fixture hang

1. Inspect the conversation-viewer broken-chain fixture from setup through initial app requests and cleanup. Instrument bounded, sanitized phase diagnostics to identify the unresolved operation. Use a controllable stalled dependency to reproduce it before Chrome starts.
2. Begin with a failing unit test for phase deadline/diagnostic behavior, an integration test with the actual fixture setup and a stalled local dependency, and an end-to-end invocation of the normal browser fixture entry point. Assert the phase in the failure and that servers, sockets, requests, and temporary files are released. Exercise successful setup to prevent regressions.
3. Apply an operation-specific finite deadline with cancellation and awaited cleanup. Keep edits on the fixture side where possible so #262 can land independently. When a common file genuinely needs both edits, reconcile it once on integration and rerun both stories.

## Claude handoff and Codex review

- Start four Claude lanes in isolated Orca worktrees from the verified base. #167 can complete fixture and scorer work while #163 develops the gate. Merge #163 before #167. #262 owns the shared browser runner and #264 owns the conversation-viewer fixture. Confirm file overlap before combining changes.
- Each lane reads the constitution and produces `spec.md`, `plan.md`, `tasks.md`, clarify, checklist, analysis and converge evidence. Map every acceptance criterion to at least one of the three required levels. Run the new tests on unchanged production code and retain commands and expected failure messages. Commit tests before production fixes. Run green and refactor checks and return the branch, commits, commands, results and remaining gaps to Codex.
- Codex reviews defect paths and false-green tests independently. Replay each red commit or perform an isolated mutation against the candidate where safe. Review preexisting data, authorization, tenant/model drift, report tampering, race and cleanup behavior, undisposed handles and cross-lane effects. Send acceptance gaps back to the owning Claude worker.
- Once a fix is validated, commit and push the integrated candidate with review evidence. Open a PR from that candidate, verify its current head, and wait for `audit`, `eval`, `test`, and `docker` success. Record validation in the issues and keep release-dependent items open until the applicable verification is complete. File independently reproduced new bugs with evidence, expected behavior, impact, priority and testable acceptance criteria after checking for duplicates.

## PR failure prevention

Apply the lessons from [PRs #322–#324](../devops/pr-ci-failure-analysis-322-324.md), [PRs #331–#339](../devops/pr-ci-failure-analysis-331-339.md), and [round 29 validation](../../specs/round-29-validation/converge.md).

- Use the repository's Node 24, a clean install, disposable stores, TLS-enabled PostgreSQL 16 and explicit `VET_PG_TEST_CONTAINER` where restore tests require it. Prove required tests ran and record skips. Run the storage guard, archive gate, compatibility check, clinical and Rx deterministic replays, specialist replays, Chrome browser suite, clean-checkout Docker suite, dependency audit, `actionlint` and `git diff --check` on the candidate. Compare the clinical and Rx behavior digests. When those digests change, track the corresponding live evidence.
- Replace timing guesses with deliberate readiness signals and contention barriers. Inject the clock before creating timer consumers and check operation-specific deadlines. Run affected browser suites without retries. Drain database pools before destroying disposable databases and keep unexpected active-pool errors visible. Use awaited child and browser shutdown with finite deadlines.
- Keep evaluation credential and model caches in disposable directories. Include SDK writes outside the checkout in the storage guard and verify that a failed setup releases its temporary state.
- Test the built application image as well as the source checkout. Load all four specialist policies inside the deployed image and verify that the image excludes evaluation reports, captures and replay material.
- Compare expected durable effects to actual persisted records and valid no-ops, rather than broad event totals. Keep previous-release dependencies independent when the candidate dependency tree differs. Verify Linux CI behavior as well as local macOS behavior wherever Chrome, signals or process scheduling differ.
- Record the exact input and candidate SHA for each gate. Refresh the current PR base, resolve overlapping changes and rerun affected or required checks at the final head. Distinguish assertion failures, exhausted command budgets, superseded jobs and known baseline flakes. A targeted passing rerun is diagnostic evidence and the required full gate must also pass.

## Baseline and review findings

On `afb9b0f` with Node 24.20.0, Codex ran the Chrome suite (71 passed), clinical and Rx deterministic replays (36 and 24 cases), focused specialist job and switch tests (93 passed), previous-release compatibility (81 passed), and the PostgreSQL TLS full storage guard (2,535 passed, 1 opt-in load test skipped). The dependency audit and `actionlint` passed. The clinical behavior digest was `92649a0f8e019f4a0f289d53c8adad86bf1c8a085d780bfaad0b082dfcda1fcd` and the Rx behavior digest was `feb2948b6f2180c1c87bcce0515b6162ba5d7450ad749a040fbc3a8abd90aeca`.

Codex independently reproduced a summary that assembled a date from unrelated record numbers and a reminder that added a weekday that contradicted the appointment date. #167 exercises these cases at the evaluation boundary. [#379](https://github.com/jbaker7989/VetManagementService/issues/379)

Codex also reproduced a native Rx evaluation report recorded successfully against the checkout catalog and rejected by a clinic using a different active catalog. The specialist CLI handles the active catalog in this round. [#380](https://github.com/jbaker7989/VetManagementService/issues/380)

The Docker gate caught missing runtime policy assets for the new specialist suites. The candidate packages the reviewed policies. A separate image probe confirmed that the existing clinical and Rx policies are also absent from the original Dockerfile. [#382](https://github.com/jbaker7989/VetManagementService/issues/382)

Under high macOS host contention, legacy Chrome runs produced DOM output and then exited through the teardown watchdog. The new conversation-viewer runner passed in the same run. The affected legacy files subsequently passed 16 of 16 tests with serial execution. Use bounded file concurrency for the full stability gate. [#381](https://github.com/jbaker7989/VetManagementService/issues/381)

The Linux Chromium preflight passed the new runner and fixture tests. The existing late-upload preview test failed once with the expected completion marker absent, consistent with the open diagnostic work. [#263](https://github.com/jbaker7989/VetManagementService/issues/263)

PR #375 merged during implementation. Codex refreshed the integration base to `7b2336a` and combined the conversation-viewer runner with the fixture's phase cancellation and cleanup. The integrated specialist tests passed all 41 tests, and the clinical and Rx behavior digests matched the baseline.
