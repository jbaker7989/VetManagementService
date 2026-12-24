# Tasks and AC/test map

All new tests live in test/dependency-security.test.js (unit), test/dependency-compatibility.test.js (integration) and test/dependency-entrypoints.test.js (e2e). RED = evidence/red.log (lock SHA 335d93ba…, before the fix); GREEN = evidence/green.log (lock SHA d6e6c785…, after fresh npm ci).

| Test (exact name) | Level | AC | RED | GREEN |
| --- | --- | --- | --- | --- |
| 67 unit: advisory range matching is exact at boundaries, prereleases and nested copies | unit | AC2 | pass (helper edge cases, no graph dependency) | pass |
| 67 unit AC1/AC2: the locked production graph resolves no version affected by a compatibly fixable advisory | unit | AC1, AC2 | **FAIL** (29 affected node/advisory pairs) | pass |
| 67 unit AC1: package.json ranges are preserved and every direct dependency resolves inside its declared range | unit | AC1 | pass (guard) at 0a342a7; after upstream #122/#123 the 0a342a7-range version **FAILS** on 9abbf3e (evidence/upstream-range-red.log) | pass with 87c31e0 ranges ^1.11.0/^1.32.3 (evidence/upstream-range-green.log, 12/12) |
| 67 integration AC2/AC4: packages loaded by express, the MCP SDK and pi resolve to fixed versions | integration | AC2, AC4 | **FAIL** (8 loaded chains vulnerable) | pass |
| 67 integration AC1: the installed production tree is exactly the committed lock (npm ci reproducibility) | integration | AC1 | pass at baseline; **FAIL** in drift probe (evidence/drift-detection.log) | pass |
| 67 integration AC4: the installed MCP SDK serves, lists and invokes tools against the real store | integration | AC4 | pass (behavior guard) | pass |
| 67 integration AC4: the SDK zod bridge and the agent's session tools still build with the installed pi/SDK/zod | integration | AC4 | pass (behavior guard) | pass |
| 67 integration AC4: the installed pi session runtime runs a tool call and reply offline, without network or credential reads | integration (followup) | AC4 | no failure to reproduce: passes on baseline pi 1.10.0 (evidence/pi-session-baseline-pi110.log, logged under its earlier name "…installed pi 1.11 session runtime…") and on pi 1.11.0; regression guard, no production change | pass (evidence/followup-green.log) |
| 67 e2e AC2: npm's view of the installed production tree contains no compatibly fixable affected version | e2e | AC2 | **FAIL** (9 installed paths) | pass |
| 67 e2e AC4: the spawned stdio MCP server lists tools and answers list_patients with redacted data | e2e | AC4 | pass (behavior guard) | pass |
| 67 e2e AC4: raw stdout of the spawned MCP server is only JSON-RPC frames and it exits on stdin close | e2e | AC4 | pass (behavior guard) | pass |
| 67 e2e AC3/AC4: the spawned HTTP server is ready, reads, refuses bad JSON bodies, then exits cleanly | e2e | AC3, AC4 | pass (behavior guard) | pass |

Adapted from df68396's ten tests: advisory data rebuilt from the current-main audit (exact per-advisory ranges instead of highest-affected), baseline ranges updated to pi ^1.10/zod ^4, added the documented semver residual check, nested/aliased/dev/link edge cases, installed==lock reproducibility, wrong-type/missing/unknown-tool MCP refusals, JSON-RPC method-not-found, malformed/oversized JSON refusal with readiness retained, and npm ls `problems` check. The stale df68396 lock was not used.

- [x] AC1: `npm audit fix` without --force; package.json unchanged; lock equals isolated dry run; fresh npm ci exit 0.
- [x] AC2: pre/post audit JSON and exit codes recorded; 29 resolved, 1 residual, 0 new; gate exit 0 applying 0 exceptions (baseline applied 7); security/audit-allowlist.json unchanged (21 historical entries, none for semver).
- [ ] AC3: developer npm test 718/718, browser 25/25, clinical/Rx replay PASS. Docker and independent full reruns pending Codex.
- [x] AC4 (developer): spawned stdio MCP + HTTP e2e and installed SDK integration GREEN.
- [ ] AC5: PR body with evidence/advisories.md (Codex).
- [x] Record source baseline, exact test names and log paths; unit/integration/E2E are distinct tests.
- [x] Implement only after RED evidence; RED log retained.
- [x] Codex independent full relevant regressions and surrounding-code review; Claude fixes with failing regressions.
- [x] Converge after independent gates (developer pre-converge in converge.md).
- [x] Commit/push, reviewable PR, verified exact-head CI/upstream SHA; update issue AC and Complete only when all gates pass.

Followup (review): real pi session check. A child process with a temp HOME/agent dir and a credential-free env builds the installed pi's real ModelRuntime (InMemoryCredentialStore, modelsPath null, allowModelNetwork false, refreshOnCreate false) and createAgentSession with the project's real createSessionTools and a real temp store, driven by pi-ai's own faux provider. It asserts the scripted tool call runs the real list_patients callback, the result reaches the next stream call linked by toolCallId and redacted, the assistant reply streams back, and 0 network attempts or real-home reads happen, with live sentinels proving the traps are armed. Fixture boundary: the model is scripted (faux), not a paid provider, and lib/agentSession.js getOrCreateSession is not called (its module-level store/workflow/timer setup is shared). The test mirrors its createAgentSession arguments with temp directories. Totals: 12 new #67 tests, npm test 719/719 (evidence/followup-npm-test.log).

- [x] Upstream reconciliation: range guard updated to current main 87c31e0 ranges; RED/GREEN recorded on the upstream-merged tree; original RED/GREEN/audit evidence preserved. [ ] Fresh final audit on the integrated head (Codex).

Publication evidence: [PR #124](https://github.com/jbaker7989/VetManagementService/pull/124), pushed head e1e58b4045c60bafe00223b07aeb22f3c5641c56 independently matched by ls-remote and [CI](https://github.com/jbaker7989/VetManagementService/actions/runs/51582358698) success (audit/eval/test/docker). Final documentation head must also pass its exact-head checks before the issue is closed; final result is recorded in PR checks and issue completion evidence.

- [x] Exact-head CI timing races (test/mcp-approval.test.js expire, test/cycle2-lease.test.js C2L e2e): reproduced RED under controlled load/stall, fixed in the fixtures only (controlled clock; observed lease expiry with a bounded test lease), GREEN under load, over-lease fail-closed control recorded. See evidence/README.md "Exact-head CI timing races". [ ] New exact-head CI (Codex).
