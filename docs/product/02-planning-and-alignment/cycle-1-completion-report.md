# Cycle 1 integration evidence (pre-review)

Integration branch: jbaker7989/vetscribe-three-cycles; base054faa14f1ee0a96998b3c2022a1f2e3abc931a1.
Selected issues: [#15](https://github.com/jbaker7989/VetManagementService/issues/15), [#16](https://github.com/jbaker7989/VetManagementService/issues/16), [#23](https://github.com/jbaker7989/VetManagementService/issues/23).
Plan: cycle-1-audit-development-plan.md; normative shared interfaces: three-cycle-shared-contract.md.
Original dirty checkout remains unchanged; initial isolated-lockfile difference preserved externally and excluded.

## Claude dispatches and integration history
- #15 ctx_ecdf73ae2218: f09b0a4 ->07cafdc; ctx_e65d474082d9:431aa90 ->03992d5.
- #16 ctx_85023b08b80d:d0c15de ->9c849b4; ctx_6594e9b200a0:26e032d/c685973/e7cf220 ->72ba9a6/f9185d5/8a91482.
- #23 ctx_ecff4b4de839:98edb61 ->4781d6b.
- Coordinator plan/contracts committed6abdea3 before dispatch.
All development used Claude in separate Orca child worktrees with local placement, disjoint production ownership and committed interfaces. No internal helper agents were used.

## Independent Codex execution
Environment: Nodev24.20.0, npm12.1.0, Docker29.10.1; browser Google Chrome158.0.8127.108.
Baseline npm test139/139, Docker18/18, zero skipped. First uninstalled baseline failed due missing openid-client; npm ci repaired environment (logs retained).
- node --test test/duplicate-identifiers.test.js:5 passed,0 failed,0 skipped.
- node --test test/http-audit-unit.test.js test/http-disclosure.test.js (initial HTTP):8 passed,0 failed.
- First integrated focused run:29 tests,28 passed/1 failed. HTTP upload-confirm reused one mutation requestId for every row; Claude fixed with deterministic per-row operation IDs and parent causation.
- node --test test/audit-events.test.js test/storage-authority.test.js after replay fix:20 passed,0 failed.
- Final focused run (audit-events/storage-authority/storage-e2e/http-audit-unit/http-disclosure/staff-access-audit/duplicate-identifiers/ui-paging):46 passed,0 failed,0 skipped.
- npm test:186 passed,0 failed,0 skipped.
- QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser:10 passed,0 failed,0 skipped.
- npm run test:docker:18 passed,0 failed,0 skipped.
All exact stdout/stderr evidence is under three-cycle-evidence/cycle1-codex-*.log. git diff --check passed.

## TDD and acceptance mapping
Per-story Spec Kit artifacts contain named test mappings and expected RED/green commands:
- specs/003-aud-atomic/: unit envelope/allowlist/fingerprint; real SQLite trigger-outage rollback, SIGKILL before/after commit, multiprocess concurrency, retry/restart/conflict, import and health; normal HTTP assignment/upload and restore/export CLI E2E.
- specs/004-aud-staff/: unit scope/redaction/paging; actual HTTP + SQLite capture/outage and OIDC identity tests; normal authenticated API,105-record browser UI and denial evidence. Controlled-store HTTP checks supplement real persistence tests and are labeled explicitly.
- specs/005-bug-duplicate-identifiers/: unit validator; real retained-file import/checkReady; spawned node server.js readiness/liveness/repair E2E.
Each item adds at least THREE distinct new automated tests across all required levels. Worker RED logs are retained and precede implementation. Atomic source migration imports protected legacy revisions separately from searchable metadata.

## Findings corrected before review
Codex identified an idempotency replay principal boundary: wrong-clinic request could reuse the prior record before identity validation. Claude reproduced RED, then validated identity before replay and bound request fingerprints to clinic/actor/initiator/reviewer. New regression tests cover wrong clinic403, changed principal409 and valid retry/restart.
Codex rejected silent100-row UI truncation and indefinite denial suppression; Claude added full-page UI traversal, short/failed/looping-page errors,105-real-patient browser coverage, every covered denial persistence, contact404 evidence and generic error behavior.
Staff16 and storage15 integration revealed incompatible initial rejection reason codes; Claude aligned the closed metadata vocabulary.

## Limits and remaining gates
One clinic per volume and existing process-local OIDC sessions remain deployment constraints. SQLite WAL and FULL synchronization provide local transactional durability, not independent production immutability. Cloud portability is an explicit authority port; a managed SQL adapter is not yet supplied.
The Bash3 host cannot execute one existing Bash4 lowercase-expansion configured-case assertion; the Node suite emits this diagnostic with zero skipped tests. It is a pre-existing environment limitation.
Per-tool scopes/outcomes, agent decision-to-mutation causation and durable background tracing belong to17 in cycle2.
Bug24 is reproduced independently: two separate process check-ins create two open visits after the same empty read. Its correction is cycle2 alongside17/19, not a fabricated enhancement.
Independent Claude review ctx_7b2c3fccb3dd found and fixed F-1 approval outcome evidence dedupe and F-2 concurrent fresh-volume WAL setup failure (Claude d17f254/9e4f0bf, integrated1cce555/fc89eac). Issues15/16 were reopened during correction;23 had no defect. Codex independently reran on fc89eac: focused55/55, fullNode195/195, Docker18/18, browser10/10, zero skipped; logs are cycle1-codex-postreview-*.log. Review report: cycle-1-claude-review.md. All issue gates are green;15/16 return to Done before final cycle publication.

Reviewer residual R-4 (bound volume anonymous after missing clinic config) is filed25 and prioritized as cycle2 security bug;24 moves to cycle3. R-3 legacy non-token IDs are retained as explicit cycle3 migration/classification compatibility evidence. No full-feature completion is claimed; #20 and later selected children remain open. Final commit/push and upstream SHA verification follow this report.
