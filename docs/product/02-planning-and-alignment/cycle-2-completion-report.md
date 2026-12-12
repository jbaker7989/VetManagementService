# Cycle 2 integration evidence

CURRENT STATUS: COMPLETE AFTER FINAL REVIEW/FIX AND CODEX GATES. The first Claude review stopped at a usage limit; after capacity recovered and a sleep interruption, task_19b07da913cb resumed as ctx_bbda621c2912 and reproduced/fixed five defects in28ada72 (integrateda92b415). Follow-up ctx_1f813acf7393 implemented persisted MCP leases and exclusive multiprocess delivery claims in cd8fcb6 (integrated16426e1). Fresh independent reviewer ctx_30c49053c9ea found and fixed C2F-17-1 (unbounded delivery recovery) in8b89f28 (integrated9d07381), adding bounded lease-driven sweeps. Codex independently passed final51focused/246Node/18Docker/10browser with zero failures/skips on that production tree. #17 returns Done; #19/#25 have no remaining review defect. The earlier incomplete7e04667 push was explicitly requested by the user; final completed cycle publication follows this report.

Branch jbaker7989/vetscribe-three-cycles; cycle1 completed/pushed1eb161132d3f008c342a5414c76cd79228529e56 with verified remote SHA.
Cycle2 plan: cycle-2-audit-development-plan.md. Specs:006-aud-workflows,007-aud-history,008-bug-clinic-config.
Issues: [17](https://github.com/jbaker7989/VetManagementService/issues/17),[19](https://github.com/jbaker7989/VetManagementService/issues/19),[25](https://github.com/jbaker7989/VetManagementService/issues/25).
Security bug25 replaced24 in cycle2 after independent cycle1 review reproduced anonymous access to a bound volume with missing clinic config.24 remains cycle3; exactly two stories plus one selected bug per cycle.

## Dispatches and commits
-17 ctx_fbff6bffd9f2:Claude53284dd ->5fb1610.
-19 ctx_e2b4699c9340:Claude0c3981e ->b827a8c; integration correction ctx_781adaf4119f:08750bc ->28c37a4.
-25 ctx_d7d3e24284d0:Claude6faff2a ->d982d33.
Plans/spec/contracts committedc133f0e/204a2d2 before parallel local Claude child worktrees. No internal subagents or production code by Codex. Codex resolved only server import conflict, retaining workflow/outbox/history imports and clinic guard.
Integration order25 ->17 ->19 respected prerequisite gates.

## What changed and why
17 adds trusted causal workflow events across agent wrappers/approval/MCP, durable outcome-before-disclosure, one-time proposal terminals, system background/recovery evidence and reusable delivery intent/outcome boundary. Actual stdio SDK tests validate protocol stdout including bulk_intake.
19 adds admin/explicit-audit-scope tenant history/export with validated filters, bounded sequence scans, snapshot-watermark cursors, explicit legacy uncertainty, before-response read/export evidence and safe bounded CSV/JSON.
25 always compares retained marker/database clinic binding to configured clinic, so missing/mismatched config cannot expose bound data. Unbound local use remains available; MCP calls same guard after17 integration.

## AC-test mapping and RED
Each item has >=3 NEW DISTINCT tests across unit, actual SQLite/project integration and normal system entry E2E. Exact names, RED commands, counts and logs are in each spec's tasks/converge.
17:15new tests; isolated context/latch/outbox rules; real SQLite causal graph/expiry/reject/outage/partial delivery/restart via SIGKILL; normal HTTP approval, real MCP stdio and spawned server background lifecycle.
19:14initial tests plus actualHTTP workflow reconstruction; isolated cursor/filter/permissions/CSV, real SQLite permission/outage/scanning, real OIDCHTTP pagination/export/tenant denial. Two characterization unit checks added after green are labeled, not claimed TDD.
25:5new tests; pure config/binding decision; real marker/SQL close/reopen and malformed binding; normal spawned server HTTP missing-config503 versus fresh local200.
Initial17/#19 RED includes missing new module/interface failures, supplemented17 behavioral RED including protocol contamination and absent-config bypass.25 first RED reproduced anonymous200. No simulation substitutes essential claims.

## Codex independent checks
Toolchain Node24.20.0/npm12.1.0/Docker29.10.1/Chrome158.0.8127.108.
First combined focused34tests:33pass/1fail. FullNode229tests:228pass/1fail. Failure was19 E2E requiring every displayed event clinicIdnorth;25 opens fresh unbound authority before binding, so storage.migrate legitimately has clinicIdnull. Claude reproduced failure, corrected test ONLY to match actual stored provenance and prove no south events (including their null migration) leak. Production cross-tenant filtering was unchanged.
Claude also added a normal OIDC/HTTP chat->real tools->proposal->approve->mutation->history reconstruction test proving actual17run and causation links, not manually seeded rows.
- node --test test/bug25-clinic-binding.test.js:5/5.
- Final focused7lane files:35pass/0fail/0skip.
- npm test final:230pass/0fail/0skip.
- npm run test:docker:18pass/0fail/0skip.
- QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser:10pass/0fail/0skip.
Docker/browser ran onb827a8c; later28c37a4 changes only test/docs, so tested production tree is identical. Exact logs three-cycle-evidence/cycle2-codex-*.log. git diff --check clean.
Existing Bash3 inability to execute one Bash4 configured-case assertion is still emitted as diagnostic; tests report zero skipped.

## Honest limits and gates
No live pi model turn or paid external transport is invoked; deterministic driver uses actual tool wrappers/gate, HTTP and MCP. Delivery outbox currently has no production caller/transport and unsupported provider inventory is explicit. A synthetic real boundary tests partial/unknown retry semantics, not actual email delivery.
MCP SIGKILL leaves an open run; web recovery deliberately does not cancel concurrently live MCP connections. Startup recovery is capped at100000 events and signals failure without advancing checkpoint when exhausted.
History has finite scan/export caps; cursors are validated clinic/filter/sequence data, not signed authority. Write outages may consume the finite SQLite busy timeout before503. No anonymous history access is added.
SQLite remains local transactional durability, not independent immutability.18still waits approved target and retention/hold/disposition policy from user.
After all Codex gates pass, issues17/19/25Done and parent13checkboxes17/19 update; independent Claude review/fix gate follows before final push. None of feature13/18/21/20 is claimed complete here.

Those initial Done updates occurred before review as requested. The subsequent failed/incomplete review supersedes them for17/25. Reproduction, Claude-owned fixes, a completed independent review and Codex post-review gates remain mandatory. Original pre-review green suite counts above remain valid historical evidence, not proof against the newly identified recovery defect.

Resumed review: six C2R tests were RED before the five fixes (approved-commit recovery, live-skip checkpoint, HTTP liveness, MCP rebinding and unknown delivery status). Codex verified41/41 after integration. The lease/claim follow-up added six more RED-first tests, additive authority lease storage, owner/fence/expiry checks, per-source recovery progress, heartbeats and expired-run sweeps; its Claude gates report47focused/242Node/18Docker/10browser. Codex post-review logs are cycle2-codex-postreview-*.log; actual completed counts and final independent verdict will be recorded after all processes settle.

Final independent report: cycle-2-final-claude-review.md. It exercised380 real cross-process expiry/renew races with zero violations and added4 tests for the resource-bound correction (unit/integration RED before fix; spawned-server characterization explicitly labeled). Final Codex logs are cycle2-codex-final-{focused,node,docker,browser}.log. Commands: ten named cycle2focused test files via node --test, npm test, npm run test:docker, and QA_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:browser. Results51/246/18/10 respectively, zero failed/skipped. git diff --check passed.

Residual limits after final review: one host clock per volume; one web server for chat/intake liveness; provider idempotency still needed for crash-unknown side effects; no production external transport; historical MCP runs predating leases remain explicitly unknown; pre-lease delivery attempts reconcile on next delivery. No in-scope lease/claim/resource defect remains identified. #18 draft policy/target is separate and remains unapproved. Cycle3 handles21legacy history and24assignment race; no full13/20release completion claim.
