# Cycle 2 integration evidence

CURRENT STATUS: INCOMPLETE / UNPUBLISHED. Claude review ctx_fa2cae5d8fe8 failed on usage capacity after code reading only. Its partial report is cycle-2-claude-review.md. Codex subsequently reproduced the recovery-checkpoint orphan defect with real SQLite; evidence cycle2-codex-recovery-checkpoint-reproduction.log. #17 and #25 are reopened, parent13 child17 unchecked;19 remains Done from its prior gates. No final green review or cycle2 push is claimed. Preserve failed task task_19b07da913cb and retry only after capacity changes; do not substitute Codex production fixes.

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
