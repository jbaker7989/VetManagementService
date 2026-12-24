# Implementation plan

## Exact-head CI review: scheduling-sensitive MCP acceptance

Final documentation-head CI exposed two pre-existing real-boundary timing races in test/mcp-approval.test.js (100 ms expiry before pending assertions) and test/cycle2-lease.test.js (300 ms lease while several MCP child processes start under full-suite CPU load). The preceding production-identical head passed. Claude must reproduce the timing assumptions RED, then make fixture time progression/observation deterministic or provide bounded realistic scheduling margins while preserving every pending/expiry, heartbeat, crash recovery, fencing, scope and protocol assertion. No production lease/approval defaults, safety thresholds or skipped checks may change. Independently run focused timing tests and the full Node gate, preserve failed CI evidence, then verify the next exact head.

Read the full committed batch plan and constitution. Own: package-lock.json; test/dependency-security.test.js; test/dependency-compatibility.test.js; test/dependency-entrypoints.test.js; Dockerfile/test/docker only if current packaging reproduction requires repair.

1. Write at least three distinct NEW tests: unit, integration crossing real project boundary, and E2E through normal entry point. Run against baseline and record expected RED by AC.
2. Implement from tasks with bounded behavior, preserving existing interfaces except additive documented changes. Run focused GREEN and meaningful regressions; capture exact commands, counts, toolchain and SHA.
3. Commit only owned changes with evidence. Codex integrates, independently executes focused/full Node/browser/clinical+Rx replay/Docker/audit suites and reviews surrounding code; Claude fixes review defects RED first.
4. Reconcile every AC, run Spec Kit converge and publish only after gates pass. Remaining blockers must stay open.

Contract decisions: Historical count 17->6 is superseded by current audit. Current pi/zod majors already changed on main; do not revert or upgrade majors. Reuse df68396 tests/evidence selectively, never stale lock wholesale. No allowlist expansion or blind Dependabot merge. At least three distinct newly introduced tests validated RED on current baseline even if adapted from unmerged work.

Review risks: Old tests may assert obsolete residual versions. npm12 script policy and Docker npm version differ. Prior hoisted @types issue appears addressed by current Dockerfile; verify real behavior and runtime health.

