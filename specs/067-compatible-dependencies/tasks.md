# Tasks and AC/test map

All new tests live in test/dependency-security.test.js (unit), test/dependency-compatibility.test.js (integration) and test/dependency-entrypoints.test.js (e2e). RED = evidence/red.log (lock SHA 335d93ba…, before the fix); GREEN = evidence/green.log (lock SHA d6e6c785…, after fresh npm ci).

| Test (exact name) | Level | AC | RED | GREEN |
| --- | --- | --- | --- | --- |
| 67 unit: advisory range matching is exact at boundaries, prereleases and nested copies | unit | AC2 | pass (helper edge cases, no graph dependency) | pass |
| 67 unit AC1/AC2: the locked production graph resolves no version affected by a compatibly fixable advisory | unit | AC1, AC2 | **FAIL** (29 affected node/advisory pairs) | pass |
| 67 unit AC1: package.json ranges are preserved and every direct dependency resolves inside its declared range | unit | AC1 | pass (guard) | pass |
| 67 integration AC2/AC4: packages loaded by express, the MCP SDK and pi resolve to fixed versions | integration | AC2, AC4 | **FAIL** (8 loaded chains vulnerable) | pass |
| 67 integration AC1: the installed production tree is exactly the committed lock (npm ci reproducibility) | integration | AC1 | pass at baseline; **FAIL** in drift probe (evidence/drift-detection.log) | pass |
| 67 integration AC4: the installed MCP SDK serves, lists and invokes tools against the real store | integration | AC4 | pass (behavior guard) | pass |
| 67 integration AC4: the SDK zod bridge and the agent's session tools still build with the installed pi/SDK/zod | integration | AC4 | pass (behavior guard) | pass |
| 67 e2e AC2: npm's view of the installed production tree contains no compatibly fixable affected version | e2e | AC2 | **FAIL** (9 installed paths) | pass |
| 67 e2e AC4: the spawned stdio MCP server lists tools and answers list_patients with redacted data | e2e | AC4 | pass (behavior guard) | pass |
| 67 e2e AC4: raw stdout of the spawned MCP server is only JSON-RPC frames and it exits on stdin close | e2e | AC4 | pass (behavior guard) | pass |
| 67 e2e AC3/AC4: the spawned HTTP server is ready, reads, refuses bad JSON bodies, then exits cleanly | e2e | AC3, AC4 | pass (behavior guard) | pass |

Adapted from df68396's ten tests: advisory data rebuilt from the current-main audit (exact per-advisory ranges instead of highest-affected), baseline ranges updated to pi ^1.10/zod ^4, added the documented semver residual check, nested/aliased/dev/link edge cases, installed==lock reproducibility, wrong-type/missing/unknown-tool MCP refusals, JSON-RPC method-not-found, malformed/oversized JSON refusal with readiness retained, and npm ls `problems` check. The stale df68396 lock was not used.

- [x] AC1: `npm audit fix` without --force; package.json unchanged; lock equals isolated dry run; fresh npm ci exit 0.
- [x] AC2: pre/post audit JSON and exit codes recorded; 29 resolved, 1 residual, 0 new; gate exit 0; allowlist unchanged (empty).
- [ ] AC3: developer npm test 718/718, browser 25/25, clinical/Rx replay PASS. Docker and independent full reruns pending Codex.
- [x] AC4 (developer): spawned stdio MCP + HTTP e2e and installed SDK integration GREEN.
- [ ] AC5: PR body with evidence/advisories.md (Codex).
- [x] Record source baseline, exact test names and log paths; unit/integration/E2E are distinct tests.
- [x] Implement only after RED evidence; RED log retained.
- [ ] Codex independent full relevant regressions and surrounding-code review; Claude fixes with failing regressions.
- [ ] Converge after independent gates (developer pre-converge in converge.md).
- [ ] Commit/push, reviewable PR, verified exact-head CI/upstream SHA; update issue AC and Complete only when all gates pass.
