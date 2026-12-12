# Cycle 3 integration report — archive approval still pending

FINAL REVIEWED SOFTWARE STATUS: All three development lanes and independent Claude review have settled. Review95bfc2d is integrated4014587 after the CI-only fixture fix4bfffe0. Codex final gates:45focused/291Node/19Docker/10browser/14actual-provider, zero failures/skips. #21 returns Done after review fixes; #24 stays Done. #18 software is reviewed/tested but the story remains OPEN on actual production target/policy/identity/alert-owner/restore-verification gates. No full nine-item or feature13 completion claim.

Selected items: [#18](https://github.com/jbaker7989/VetManagementService/issues/18) archive/integrity, [#21](https://github.com/jbaker7989/VetManagementService/issues/21) legacy migration and [bug24](https://github.com/jbaker7989/VetManagementService/issues/24) multiprocess assignment.
Plan/contracts: cycle-3-audit-development-plan.md, committed before dispatch (finalizedbe1e3b3). Spec Kit009/010/011 contain spec/plan/tasks/clarify/checklist/analysis/converge and named AC-test maps.
No full three-cycle completion is claimed while18actual target/policy approval is absent.

## Claude development lanes and integration
- Archive ctx_0846b6c0dc20: f72dd48 ->6da0dcb; follow-up ctx_4a1039b00b1c:144a183 ->05324cd.
- Migration ctx_7d43a1588ebf:bd6baf3/39a6a02/482cd70 ->be806c5/336dd4a/dedb80b.
- Assignment ctx_1c967ccfe361:edefcb9 ->a9d09c8.
All three started in parallel local Orca child worktrees; disjoint file/section ownership and interfaces were committed first. Codex integrated without discarding changes and independently executes gates; all production changes/fixes are Claude-owned. Original dirty checkout untouched.

18software adds explicit policy activation checks, role-separated S3-compatible adapter, canonical signed manifests/hash chains, finite delivery/retry/backlog alerts, before-send durable pending batch, operator reconciliation and isolated restore. Current target/retention proposal is DRAFT, not activation approval.
21 adds retained-source inventory/dry-run/apply/check-ids CLI, trusted transactional import ledger/dedupe, original time versus importedAt/provenance, unknown attribution, cutoff/gaps and exact accepted/rejected/duplicate reconciliation. Same file renamed, appended/overlapping exports, restart/crash and rollback retain dedupe. Legacy IDs that audit cannot reference fail readiness with value-free repair guidance rather than silently change IDs.
24 moves open-visit select/create/update and its evidence into one authority transaction across processes. A shared commitChangeIn helper preserves prior mutation evidence/fencing. Existing roster validation and normal HTTP assignment entry remain intact.

## Tests first and real boundaries
18 initially16new tests with expected RED; follow-up adds four behavior regressions. Final lane tests:8unit and12actual local Object Lock provider/CLI checks. Provider is Versity gatewayv1.12.0 pinned by digest after anonymous MinIO pulls failed. Fixture identities enforce real403s, compliance lock denies root delete, and operator CLI restores after source removal. Local fixture is not host-loss-independent cloud evidence.
21 adds18tests (10unit,6real-file/SQLite/child-process integration,2normal CLI/OIDC/HTTP/server E2E), all first run RED. Counts/provenance/redaction, renamed/overlapping/appended inputs, crash/restart/rollback and invalid reference IDs are covered. Changes to two older test expectations are justified in converge.
24 adds6tests, all first run RED: pure decision unit, real multiprocess duplicate/close/identity/rollback integration and two real spawned HTTP servers sharing a volume. Existing queue caused two open visits and inconsistent responses; new transaction yields one open visit.
No essential boundary is skipped or replaced by mocks. Deterministic timing/fault seams supplement real storage/process/provider behavior.

## Codex findings corrected by Claude
18initial writer needed GetObject to compare existing keys, violating append-only runtime role. Follow-up removes read permission:412requires a separate operator to compare exact version/hash/signature against saved source intent before checkpoint acknowledgement or quarantine.
18initial crash-afterACK replay rebuilt its batch from a growing source, potentially duplicating prior events. Codex identified this; Claude reproduced via SIGKILL+new events and now persists exact bytes/key/hash before send.
18initial projection rejected legitimate null-clinic pre-binding migration events, blocking all archive progress. Follow-up retains clinicIdnull and explicit unbound_legacy provenance under the bound source-volume manifest, while rejecting another nonnull clinic; actual21import+archive+restore E2E covers compatibility.

## Independent Codex evidence
Toolchain Node24.20.0/npm12.1.0/Docker29.10.1/Chrome158.0.8127.108.
- Bug24 focused:6pass/0fail/0skip.
- Migration+assignment focused:24pass/0fail/0skip.
- Combined archiveunit+legacy+assignment focused:32pass/0fail/0skip.
- Full npm test278/278, Docker18/18, browser10/10 and real-provider12/12; zero failed/skipped. Combinedfocused32/32. All commands completed successfully on integrated05324cd production tree.
Exact commands/stdout/stderr: three-cycle-evidence/cycle3-codex-*.log. Initial dependency-install overlap caused a setup-only missing-package failure; preserved as cycle3-codex-dependency-setup-race.log, then npmci completed before focused rerun. No production failure is attributed to that setup run. git diff --check passed.
Provider command npm run test:archive builds/starts/removes actual fixture, with no skip fallback. It must pass independently of Node tests. Draft/test-in-production policy refusal prevents accidental activation.

## External PR26 CI failure (separate from nine selected items)
User identified PR26 Docker failure on published0fdf870: run49009488686, Nodepass, Docker17/18. The malformed-volume repair test never becomes ready on GitHub Linux after host repair; possible fixture UID/SQLite write mismatch is being investigated by Claude ctx_fce0b3f0e2c8 from the exact failed base. Do not weaken readiness or silently retry CI. This fix will integrate and require an independent Docker rerun before publication; actual GitHub result must be verified.

Resolved: Claude reproduced the exact failure on Linux UID1001 and committed test-only4bfffe0. A0755runner-owned bind mount prevented the non-root node image from creating SQLite files, so the initial503 passed for the wrong reason. Shared-group2770fixture/0660files, --group-add and explicit writability preconditions repair the test without production changes or world-writable permissions. Codex fixture4/4/fullNode282/Docker19 passed. CI-only4bfffe0 was ordinarily pushed first; GitHub Ubuntu run49012549053 passed BOTH jobs. Details/logs: pr26-ci-readiness-root-cause.md and pr26-gh-ci-fixed.json. Only eight UNPUBLISHED cycle3commits were rebased onto that CI patch; published history was never rewritten and no force push occurred.

## Completion gates and limits
21and24may be Done only after integrated Codex gates, then independent Claude review/test and any fixes.18remains OPEN: no approved independent production target, identities, retention/hold/disposition policy, alert owner or production restore proof. User requested only aud-018-archive-retention-proposal.md; no cloud resources or long-lived production locks were provisioned.
Actual providerfixture demonstrates software and configured test controls, not approved production immutability. Writer is PutObject-only; operator read/hold/disposition identities are never runtime credentials. Archive is operator CLI until an approved deployment supplies scheduling/alert ownership.
24HTTP requests receive fresh server-generated IDs; explicit retry replay is proven at the store boundary, not falsely claimed as a client Idempotency-Key API. Roster is read outside the assignment transaction; clinical decision/evidence are inside. Finite SQLite busy waits remain retryable503.
Parent13must reflect21only when done,18and20stayopen. Final cycle/report ordinarypush/remoteSHA follows independent review and CI fix gates; report partial approval-bound scope honestly.

## Final independent review and Codex rerun
Reviewer ctx_9e30cd51e64c, report cycle-3-claude-review.md, found six violations and fixed each after expected RED: read-only legacy commands caused clinical cutover; canonical revision source ignored caps; stale archive checkpoint-lock recovery raced; hold/disposition cases could target another clinic; object reads allocated before checking the size cap; restore allowed symlink redirection. #24 had no defect and gained cross-process retry/principal coverage. The review adds9Node and2actual-provider tests. #21 was reopened during correction and now returns Done after final Codex gates.

Exact final commands/results in three-cycle-evidence/cycle3-codex-postreview-*.log: focused seven files45/45; npm test291/291; npm run test:docker19/19; QA_CHROME npm run test:browser10/10; npm run test:archive14/14. No failures/skips, provider container/anonymous volumes removed, git diff --check clean. Current Node count includes the CI worker's4fixture tests. Toolchain remains Node24.20.0/npm12.1.0/Docker29.10.1/Chrome158.0.8127.108.

Residuals explicitly remain with OPEN18: real independent target and scoped deployment controls are unapproved; hold/disposition case approvals are file assertions rather than authenticated/durably governed workflows; production disposition certificates need durable governance; production verification/restore sizing needs bounded streaming for large archives; no production scheduler/alert owner is activated.21's declared input bounds are finite but large imports/canonical history can require substantial memory; document sizing/streaming before large-clinic deployment. These limits are not represented as production immutability or release signoff. The user-visible retention proposal remains DRAFT.
