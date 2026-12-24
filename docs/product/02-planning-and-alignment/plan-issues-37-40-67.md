# Development plan: audit ordering, eval diagnostics and dependency repair

Date: 2026-12-24. Issues: #37, #40 and #67 in jbaker7989/VetManagementService.
Status: ready for implementation after current-main baseline inspection.

## Inspected integration baseline and concrete contracts

- Integration branch: `jbaker7989/vetscribe-37-40-67`; fetched main `0a342a7a27f10758a574d9ee73ef1a150c487fef`. Original checkout remains untouched. GitHub inspected 2026-12-24: #37/#40/#67 OPEN, #70 CLOSED, #97 externally blocked.
- Toolchain: Node v24.20.0, npm 12.1.0, Docker 29.10.2. Locked install succeeds; lock SHA256 `335d93ba6bdb4c64312bb8663516557510f596a38a36515d1b0fe02ca22bb560`. Baseline production audit exits 1 with 9 packages (0 critical, 3 high, 5 moderate, 1 low), rather than historical counts. Evidence: `specs/batch-37-40-67/evidence/`.
- #37 implementation boundary: `lib/auditHistory.js`, `lib/store.js`, `lib/storage/sqliteAuthority.js` and authority-port contract; HTTP registration already lives in auditHistory. Browser state lives in `public/app.js`, query helpers in `public/history.js`, markup in `public/index.html`. Add a bounded descending datastore query; do not load full history and reverse it. Preserve default asc, export asc and legacy v1 cursors as asc only; new cursors bind explicit order. Use a strict exclusive descending position with a frozen inclusive watermark without unsafe watermark+1 arithmetic. Adapt trusted store transaction reads if needed without changing their default semantics.
- #40 implementation boundary: `scripts/eval.js`, `lib/eval/{runner,worker,scorer,format,approver}.js`; model disclosure helpers are `lib/modelViews.js`, not a generic free-text redactor. Extend SEC-002 disclosure policy conservatively for text/nested diagnostics; never assume redactPatient handles free text. Introduce separately versioned additive diagnostics, bounded safe report serializer and atomic no-clobber capture writer. Clinical reference directory stays `eval/recordings`; default capture directory is `eval/captures`. Keep replay raw transcript for execution transient, and sanitize every persisted diagnostic/capture. Deterministic injected session/provider tests exercise actual callbacks without paid calls; report evidence as synthetic.
- #67 baseline already has pi 1.10 and zod 4 upgrades. Old `df68396` predates these and MUST NOT replace current lock wholesale. Reuse/adapt its ten tests and original RED evidence, then reproduce current affected graph RED and patch current lock using compatible npm audit fix. PR #121 proposes pi 1.11 + SDK 1.32.3; #122 proposes SDK 1.32.3 and overlaps lock. Neither branch is to be modified or merged. Current Dockerfile already removes hoisted @types after production install: reproduce whether the prior packaging bug still exists before proposing a fix; runtime modules must remain intact.
- Ownership: Claude history owns the #37 paths and `specs/037-newest-history`; Claude diagnostics owns eval paths/new diagnostic modules and `specs/040-eval-diagnostics`; Claude dependencies owns package-lock/dependency tests, necessary Docker repair and `specs/067-compatible-dependencies`. Shared package.json/scripts/workflows and broad docs require coordinator coordination. No worker edits another workspace.
- Independent completion commands: focused new tests; `npm ci`; `npm test`; `QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser`; `npm run test:eval -- --replay`; `npm run test:eval -- --suite rx --replay`; `npm run test:docker`; `npm audit --omit=dev --json`; `node scripts/audit-gate.js`; actionlint only if workflows change. Browser initial unconfigured run fails because QA_CHROME is required; configured rerun is baseline. Do not run shared Docker image tests concurrently between workers and integration.
- Spec Kit workflow is artifact-based in this repository (no checked-in slash-command scripts). Per-item spec/plan/tasks/clarify/checklist/analysis are committed before development, then converge and AC maps are reconciled after independent checks. All incomplete gates remain explicitly unchecked.

## Selection and outcomes

#70 is now closed. #97 remains source-verification blocked, with partial software already delivered in #107. This batch selects independent ready stories #37 and #40 and carries forward P0 bug #67. Do not reopen completed work or manufacture a real FDA fixture. No production deployment or PR merge is requested.

| Item | User outcome | Ownership |
|---|---|---|
| #37 | Recent activity appears first, with stable paging and an oldest-first option | Claude: history query/cursor, HTTP/UI and tests |
| #40 | Failed evals contain useful bounded diagnostics without leaking contacts or overwriting reference recordings | Claude: eval runner/report/recording paths and tests |
| #67 | Compatible security updates remove the targeted production advisories while app/MCP behavior remains correct | Claude: dependency graph, lockfile and regression tests |

Codex owns integration, independent execution of tests, final code review and acceptance reconciliation. Workers use isolated Orca worktrees from one reviewed plan commit. Resolve shared files through the coordinator; do not edit the dirty original checkout or other active worktrees.

## 1. Baseline and Spec Kit preparation

1. Read AGENTS.md, nested instructions and .specify/memory/constitution.md before implementation. Fetch current main and identify its SHA and latest relevant PRs. Never use the old original checkout as the code baseline.
2. Inspect existing #67 commit df68396 and open Dependabot PRs #121/#122. Determine whether current main already contains some fixes. Reuse verified compatible work without blindly cherry-picking stale lockfiles or merging unrelated PRs. Coordinate overlapping lockfile changes.
3. Copy this plan into the integration worktree, refine actual paths/interfaces, and create per-issue Spec Kit spec.md, plan.md, tasks.md, clarify/checklist/analyze and evidence artifacts. Every acceptance criterion maps to tests and tasks. Commit the plan before Claude starts development.
4. Capture Node 24/npm/tool versions, baseline focused/full tests, actual production audit JSON/exit code, lockfile hash and baseline current behavior for all three items. Distinguish existing failures from regressions. Never interpret audit service errors as zero vulnerabilities.
5. Dispatch three Claude developers concurrently through Orca with the plan and explicit file ownership. Each writes and executes new tests FIRST, records expected RED, implements and records GREEN. At least three distinct NEW tests per item: unit, real-boundary integration, and normal-entry end-to-end. Existing coverage is additional.

## 2. Story #37: newest-first history

### Behavior and design

1. Inspect the current snapshot watermark, clinic-bound cursor, filter encoding, scan bounds, chunking and history self-audit mechanism. Keep export in ascending audit sequence order. Preserve existing API default for callers unless issue/code conventions explicitly require a change; set the History UI default to descending explicitly.
2. Accept only documented order values asc/desc. Reject invalid order and incompatible cursor/order/filter/clinic combinations using generic client errors, without disclosing foreign cursor contents. Include direction in authenticated/validated cursor state and any canonical filter fingerprint. Define treatment of legacy ascending cursors explicitly and test it; do not silently reinterpret them as descending.
3. Use sequence order, not timestamps, to break ties and handle clock skew. Descending pages traverse strictly below the last returned sequence within the frozen upper watermark. Ascending pages retain their existing semantics. Off-by-one errors must not duplicate or omit boundary records.
4. Apply query filters and scan/page limits consistently in both directions. Calculate continuation from actual scanned progress when filtered chunks yield no visible rows. Prevent infinite empty-page loops or cursor reset across chunk boundaries. Preserve integer safety and input validation for limits/sequences.
5. Capture the watermark before recording history-read audit evidence. New appends and that read event do not enter the snapshot being paged. Deleted/legacy/unknown-attribution events follow existing rules without widening tenant access.
6. Add an accessible oldest/newest toggle to History. Changing order or filters resets pagination; late responses from a previous direction cannot overwrite current results. Cancel or ignore stale requests. Show empty/loading/error states and keep record links, escaping and role checks intact.
7. Document API order semantics, cursor binding, default behavior and unchanged export ordering. No datastore migration unless inspection demonstrates a need; plan rollback so old consumers still query ascending history.

### Required RED-first coverage

- Unit: descending sequence traversal with equal timestamps, empty results, invalid order and cursor order mismatch; verify limits and exhaustion.
- Integration: real audit store across more than one scan chunk, sparse filters, identical timestamps, concurrent appends after watermark, no duplicate/missing IDs, read-self-audit exclusion, clinic isolation and unchanged export order.
- End-to-end: real server/API pagination and a browser test proving newest-first initial display, oldest-first toggle, pagination reset and stale-response handling. Browser fixture uses synthetic events with deterministic ordering.

## 3. Story #40: bounded and safe eval diagnostics

### Behavior and design

1. Trace the existing eval runner, agent/tool callbacks, report schemas, reference replay, redaction helpers and --record behavior. Introduce an explicit versioned additive diagnostic shape so old report readers and replay remain compatible.
2. Each live case stores truncated final reply and tool entries containing tool name, parameter keys, outcome (approved/refused/error), safe error code and duration. Do not infer approval from mere invocation; use actual execution outcomes. Stable keys and deterministic ordering make reports comparable.
3. Bound per-case tool count, reply bytes/characters, key counts/lengths and diagnostic total size. Record truncation flags and dropped counts rather than silently losing data. Use a monotonic injectable timing source and test missing/incomplete tools, cancellation, exceptions and non-finite durations.
4. Redact before persistence and before console summaries. Never serialize raw exception stacks, provider credentials, owner contact details or arbitrary nested tool arguments. Parameter keys are allowed; values require a clearly documented expected-field allowlist from synthetic golden cases. Apply existing SEC-002 helpers to final replies and expected/actual diagnostics, including nested values and contact-like text. Cycles or malformed callback data must not crash report generation or bypass bounds.
5. Failed-field entries explicitly distinguish absent values from null/false/zero/empty string. Store expected/actual using the same safe serializer and limits. No cross-case trace accumulation or leakage from retries.
6. --record writes to a separate capture directory by default. Existing eval/recordings references cannot be overwritten without explicit --overwrite. Validate canonical paths and identifiers against traversal, absolute paths, symlinks and collisions. Write atomically; a failed/interrupted write cannot truncate an existing reference. Do not silently overwrite earlier captures, including parallel runs.
7. Document report fields, bounds, retention of synthetic captures, replay versus live evidence, and exact overwrite semantics. Persisted artifacts contain no real patient data. Live provider calls require the established credential/permission workflow; deterministic fake-provider E2E is required independently and must be labelled honestly.

### Required RED-first coverage

- Unit: trace shape, all outcomes, timing, bounds, redaction, absent/value distinctions and safe error codes.
- Integration: actual eval execution callbacks through report serializer and temporary filesystem; verify per-case isolation, partial failures and capture/reference separation with overwrite refusal.
- End-to-end: spawned normal eval CLI with a deterministic synthetic provider or supported test runner entry point; assert failing-case diagnostics, output limits and record/reference hashes. Test explicit overwrite, traversal/symlink refusal and interrupted/duplicate write cleanup. Run clinical and Rx replay suites after implementation.

## 4. Bug #67: compatible dependency vulnerability repair

1. Reproduce the affected current dependency graph and production audit; map targeted advisory identities and paths. Historical counts (17 to 6) are an issue baseline, not an invariant if upstream advisories have changed.
2. Inspect df68396 tests/lockfile and current Dependabot changes. Reuse only changes compatible with current main and scope. Run npm audit fix without --force; avoid major upgrades #68/#69 and preserve package.json ranges unless a demonstrated constraint blocks an intended compatible update. Inspect and explain every package update.
3. First RED test must detect the actual targeted affected dependency graph or functional regression safely, without developing exploit techniques. Add a unit resolved-graph test, an integration test against installed dependency boundary and a normal application/MCP E2E test, adapting existing unmerged tests only after validation.
4. Fresh npm ci must reproduce the final graph. Actual audit output must identify each resolved advisory and every remaining advisory/follow-up. Do not expand #70 allowlists to hide unrelated new findings; triage them explicitly.
5. Verify the stdio MCP server starts, lists tools and answers list_patients with synthetic data, protocol stdout stays clean and contacts stay redacted. Verify normal HTTP entry points and readiness after the install. Bound child process runtimes and clean up test data.
6. Prior work reported Docker failure due to hoisted @types packages. Reproduce on current main, determine whether the assertion or packaging is wrong and send the fix to Claude. Do not weaken the test or delete dependencies blindly to claim pass. Runtime-required packages remain available and the production image stays minimal/non-root.
7. Run focused, Node, browser, clinical/Rx replay, Docker and the current security gate on the integrated graph. Include resolved advisory list in the PR/report. Keep residual major-upgrade risks visible.

## 5. Parallel integration and bug review

1. Claude #37 owns audit-history/UI files; #40 owns eval files; #67 owns lockfile/dependency tests. Codex coordinates package scripts and shared docs/test helpers. Workers must request shared-file changes instead of clobbering them.
2. Integrate the dependency repair first when feasible, then history and eval changes. Reconcile current main changes and active PR overlap deliberately. Re-run a clean locked install after graph changes.
3. Codex reviews the combined code against every criterion: tenant/cursor authorization, scan bounds, snapshot stability, response races, redaction-before-persistence, file overwrite safety, cleanup, dependency compatibility, CLI exit propagation and error paths. Review relevant surrounding code for edge cases, not just the changed lines. Send production fixes to Claude with reproducing regression tests.
4. Codex independently executes exact required commands supported by current package scripts: focused new tests, full npm test, browser, clinical and Rx replay, Docker, actionlint if workflows change, and actual production audit/security gate. No skipped checks or weakened safety thresholds. Repeat only after fixes or unresolved concerns justify it.
5. Complete Spec Kit converge, AC/test maps and final evidence. Capture exact SHA/tool versions, pass/fail counts, RED/GREEN logs, review findings and remaining limitations. Fix blocking in-scope bugs before completion; record reproduced unrelated defects separately without claiming they are fixed.

## 6. Publication and Done gates

Each issue requires its three new test levels, full relevant regressions and Codex review to pass. Commit only batch-owned files; ordinarily push a feature branch and verify upstream SHA. Create a reviewable PR with problem/behavior and validation evidence, then verify CI on the exact head. Do not merge or deploy under this request.

Update acceptance checkboxes, link tests/specs/commit/PR and mark each issue Complete only when its actual gates are met. External blockers keep the affected issue open; independent successful items can publish. Preserve the dirty original checkout and never force push or rewrite unrelated branches. Final report includes plan link, all three issue states, worker dispatches, tests, review fixes, branch/commit/PR and verified push/CI.

## Completion reconciliation (2026-12-24)

Implementation, RED/GREEN AC maps, Codex independent review and local gates are complete; see specs/batch-37-40-67/converge.md. [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124) is published without merge/deploy. Exact-head e1e58b4 [CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) passed audit/eval/test/docker, and final documentation-head checks remain mandatory before issue completion. Upstream main advanced to 87c31e0 through external Dependabot122/123 merges; final manifests equal main, so #67 adds regression coverage/evidence rather than duplicate lock changes. Semver GHSA-rfgr-cjwv-66j6 remains moderate and tracked by #68; no new exception. Final issue statuses and immutable head/CI proof are recorded on the PR and issues.
