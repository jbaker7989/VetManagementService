# #67 Compatible dependency security patches

Status: developer implementation complete with RED/GREEN evidence; independent Codex gates and review pending. Source: GitHub issue #67 and docs/product/02-planning-and-alignment/plan-issues-37-40-67.md. Baseline main 0a342a7; reconciled with current main 87c31e0 (see evidence/README.md, Upstream reconciliation).

Clarified on current main: the issue's historical 17 -> 6 counts are superseded. Current main audit is 9 packages (3 high, 5 moderate, 1 low, 30 advisories); the compatible fix leaves 2 moderate entries (1 advisory: semver GHSA-rfgr-cjwv-66j6 via pi-coding-agent's exact pin). See evidence/advisories.md.

| ID | Requirement | Acceptance evidence | Status |
| --- | --- | --- | --- |
| AC1 | npm audit fix without force preserves package.json ranges unless demonstrated constraint | Unit ranges/lock-root test; integration installed==lock test (drift probe RED); fresh npm ci; package.json unchanged | Developer GREEN |
| AC2 | Fresh production audit documents exact resolved and residual advisory identities on current main | Unit graph test RED->GREEN; integration loaded-chain test RED->GREEN; e2e npm ls test RED->GREEN; pre/post audit JSON, 29 resolved, 1 residual, gate exit 0 applying 0 exceptions (baseline applied 7); security/audit-allowlist.json unchanged (21 historical entries, none for semver) | Developer GREEN |
| AC3 | Full Node/browser/clinical/Rx/Docker regression suites pass | Developer: npm test 718/718, browser 25/25, clinical 36 and Rx 23 replay PASS. Docker and independent reruns: Codex | Pending independent (Docker not run by developer) |
| AC4 | Normal MCP stdio starts, lists tools, answers synthetic list_patients; HTTP readiness/read works | Integration in-memory SDK + real store; e2e spawned stdio SDK client, raw stdio frames, spawned HTTP server incl. bad-JSON/oversize refusal | Developer GREEN |
| AC5 | Reviewable PR lists every fixed advisory and residual scope | evidence/advisories.md ready for the PR body; PR is Codex's | Pending Codex |

No production deployment or merge. Synthetic fixtures only; no credentials or clinic data in evidence.

Upstream reconciliation: main 87c31e0 independently reached the identical patched lock via Dependabot #122/#123, merged by another actor, with root ranges pi ^1.11.0 and SDK ^1.32.3. Against current main, #67 contributes 12 regression tests and evidence rather than a net dependency patch. The AC1 guard tracks the current-main ranges. RED is evidence/upstream-range-red.log and GREEN is evidence/upstream-range-green.log. A fresh final audit is pending with Codex.

## Codex local acceptance reconciliation

Local implementation, independent review and test gates passed on integrated code aac4cc9 including main 87c31e0. See [batch converge](../batch-37-40-67/converge.md) for exact commands, counts, logs, upstream reconciliation and residuals. Publication and exact-head CI remain a separate gate before issue completion.

## Publication

Development and independent acceptance gates complete. [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124) is reviewable and unmerged. [Initial publication CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) passed on exact head e1e58b4; final documentation-head verification and issue lifecycle evidence live in the PR checks and issue comments.
