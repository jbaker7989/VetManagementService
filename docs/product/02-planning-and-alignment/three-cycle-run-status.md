# VetScribe three-cycle development: status and evidence

Integration branch: `jbaker7989/vetscribe-three-cycles`. Repository: [VetManagementService](https://github.com/jbaker7989/VetManagementService). Original coordination task: `task_ac7544878941`; run: `run_0af1e86a689f`.
The original dirty checkout has not been switched, reset or edited. The integration lane began at inspected prerequisite `054faa14f1ee0a96998b3c2022a1f2e3abc931a1`.

This is an evidence index, not a claim that blocked #18 or release feature #13 is complete.

|Cycle|Selected items|Plan|Current state|
|---|---|---|---|
|1|[#15](https://github.com/jbaker7989/VetManagementService/issues/15), [#16](https://github.com/jbaker7989/VetManagementService/issues/16), bug [#23](https://github.com/jbaker7989/VetManagementService/issues/23)|[Cycle 1 plan](cycle-1-audit-development-plan.md)|Done, independently reviewed/fixed/tested, pushed `1eb161132d3f008c342a5414c76cd79228529e56`|
|2|[#17](https://github.com/jbaker7989/VetManagementService/issues/17), [#19](https://github.com/jbaker7989/VetManagementService/issues/19), bug [#25](https://github.com/jbaker7989/VetManagementService/issues/25)|[Cycle 2 plan](cycle-2-audit-development-plan.md)|Done after resumed and fresh independent concurrency review, pushed `0fdf87040afee050e30edc7eaa512204ffef8e25`|
|3|[#18](https://github.com/jbaker7989/VetManagementService/issues/18), [#21](https://github.com/jbaker7989/VetManagementService/issues/21), bug [#24](https://github.com/jbaker7989/VetManagementService/issues/24)|[Cycle 3 plan](cycle-3-audit-development-plan.md)|Reviewed software integrated; #21/#24 Done after final gates; #18 remains approval/deployment blocked|

All six distinct story selections and three reproduced bug selections are accounted for. Security bug #25 outranked #24 after cycle-one review; #24 moved to cycle three. Each item has new unit, actual boundary integration and normal-entry E2E tests, with RED and AC maps in its Spec Kit artifacts. A local provider fixture does not satisfy #18's independent production deployment/approval gate.

## Exact Codex checks

|Cycle/gate|Focused|Full Node|Docker|Browser|Real archive provider|
|---|---:|---:|---:|---:|---:|
|1 post-review|55|195|18|10|Not applicable|
|2 final post-review|51|246|18|10|Not applicable|
|3 initial integrated|32|278|18|10|12|
|3 final post-review (including CI fixture tests)|45|291|19|10|14|
|PR26 fixture repair|4|282|19|No production change|No production change|

All listed completed checks passed with zero failures/skips. Toolchain: Node24.20.0, npm12.1.0, Docker29.10.1 and Chrome158.0.8127.108. The pre-existing Bash3 configured-case diagnostic remains documented; it does not report skipped tests.

Detailed reports and test maps:
- [Cycle 1 completion](cycle-1-completion-report.md), [independent review](cycle-1-claude-review.md), specs003/004/005.
- [Cycle 2 completion](cycle-2-completion-report.md), [resumed review](cycle-2-claude-review.md), [fresh final review](cycle-2-final-claude-review.md), specs006/007/008.
- [Cycle 3 integration](cycle-3-completion-report.md), specs009/010/011; [independent review](cycle-3-claude-review.md) complete with six RED-first fixes and final Codex gates.
- Exact stdout/stderr is under [three-cycle-evidence](three-cycle-evidence/) and the corresponding spec evidence folders.

Codex planned, coordinated, integrated and independently ran tests. Claude implemented all production code and fixes. No internal helper agents, force pushes or PR merges were used.

## Claude dispatches

Cycle 1 development: #15 `ctx_ecdf73ae2218`, #16 `ctx_85023b08b80d`, #23 `ctx_ecff4b4de839`; followups `ctx_e65d474082d9` and `ctx_6594e9b200a0`. Independent reviewer `ctx_7b2c3fccb3dd` found and fixed two defects.

Cycle 2 development: #17 `ctx_fbff6bffd9f2`, #19 `ctx_e2b4699c9340`, #25 `ctx_d7d3e24284d0`; history integration followup `ctx_781adaf4119f`. Review `ctx_fa2cae5d8fe8` stopped at capacity and left a partial report; same task retried as `ctx_bbda621c2912` after capacity recovered. Followup `ctx_1f813acf7393` added MCP leases and exclusive delivery claims. Fresh final reviewer `ctx_30c49053c9ea` corrected unbounded recovery. Every confirmed defect has RED-first regression evidence and final independent Codex gates.

Cycle 3 parallel development: archive `ctx_0846b6c0dc20`, migration `ctx_7d43a1588ebf`, assignment `ctx_1c967ccfe361`. Archive followup `ctx_4a1039b00b1c` removed writer reads, persisted exact pending batches and retained explicit unbound provenance. Independent review `ctx_9e30cd51e64c` completed, fixing six contract violations in95bfc2d (integrated4014587). #24 had no defect; #21 was reopened for corrections and returned Done after final gates.

PR26 test-only CI repair: `ctx_fce0b3f0e2c8`, commit `4bfffe08e22809d7f6216bd428f611bac30db5ad`.

## PR26 and publication

[PR26](https://github.com/jbaker7989/VetManagementService/pull/26) CI failed on published `0fdf870`: Node passed, Docker17/18. The readiness-repair fixture was runner-owned0755, so Linux's non-root container could not create the SQLite authority; the initial malformed503 also passed for the wrong reason.

Claude reproduced the unmodified failure using Linux Docker/UID1001, then fixed only test fixture permissions and cleanup, without changing production readiness or using world-writable directories. A new precondition proves container writes work before testing corruption. [Root cause and Linux/macOS evidence](three-cycle-evidence/pr26-ci-readiness-root-cause.md).

Only eight UNPUBLISHED cycle-three commits were rebased onto the exact CI-fix commit so it can be ordinary-pushed independently to PR26; no published commits were rewritten and no force push is needed. Worker review bases still have the same production tree, and integration preserves their fixes. Codex passed fixture4/4, full integrated Node282/282 and Docker19/19, zero skipped. CI-only commit4bfffe08e22809d7f6216bd428f611bac30db5ad was ordinarily pushed to PR26; GitHub Ubuntu run49012549053 passed both jobs on that exact CI patch. The reviewed cycle-three publication follows final report commit; its new CI result is checked at delivery time.

## Remaining approval and honest limits

The user selected 90-day retention for ALL audit-event classes after reviewing [the proposal](aud-018-archive-retention-proposal.md). This replaces its earlier7-year/1-year durations. The S3 deployment target, retention clock, identities and hold/disposition controls remain draft; no AWS resources, credentials, production locks or deletion jobs were provisioned.

#18 remains OPEN until an actual independent target, scoped identities, retention/hold/disposition policy, key lifecycle controls, alert owner and production isolated-restore proof are approved and verified. The Versity Object Lock fixture proves the software and its configured TEST controls only; it shares this host and is not host-loss-proof. Production activation rejects draft/test policies.

The parent [#13](https://github.com/jbaker7989/VetManagementService/issues/13) remains OPEN with completed child checkboxes accurate. [#20 release coverage/recovery](https://github.com/jbaker7989/VetManagementService/issues/20) is outside the six selected stories and remains OPEN. No live model or real external message delivery is claimed. Leases assume one host clock per volume; existing one-web-instance OIDC/session assumptions remain documented. Historical uncertainty is rendered explicitly.

## Final scope and approval boundary

All workers have settled and all independently implementable code/test/review work is complete. Eight of the nine selected items are Done; #18 remains OPEN. Final reviewed code is integrated4014587 with final45/291/19/10/14 gates. No full-feature or production archive approval is claimed. Final branch/publication SHA and GitHub CI result are supplied in the delivery message; ordinary push only, no PR merge. Hold/disposition authentication and durable governance, production target/key/identity checks, alert ownership and real isolated-cloud restore remain #18 gates alongside approval of the draft policy.
