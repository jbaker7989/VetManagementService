# Implementation plan

Read the full committed batch plan and constitution. Own: package-lock.json; test/dependency-security.test.js; test/dependency-compatibility.test.js; test/dependency-entrypoints.test.js; Dockerfile/test/docker only if current packaging reproduction requires repair.

1. Write at least three distinct NEW tests: unit, integration crossing real project boundary, and E2E through normal entry point. Run against baseline and record expected RED by AC.
2. Implement from tasks with bounded behavior, preserving existing interfaces except additive documented changes. Run focused GREEN and meaningful regressions; capture exact commands, counts, toolchain and SHA.
3. Commit only owned changes with evidence. Codex integrates, independently executes focused/full Node/browser/clinical+Rx replay/Docker/audit suites and reviews surrounding code; Claude fixes review defects RED first.
4. Reconcile every AC, run Spec Kit converge and publish only after gates pass. Remaining blockers must stay open.

Contract decisions: Historical count 17->6 is superseded by current audit. Current pi/zod majors already changed on main; do not revert or upgrade majors. Reuse df68396 tests/evidence selectively, never stale lock wholesale. No allowlist expansion or blind Dependabot merge. At least three distinct newly introduced tests validated RED on current baseline even if adapted from unmerged work.

Review risks: Old tests may assert obsolete residual versions. npm12 script policy and Docker npm version differ. Prior hoisted @types issue appears addressed by current Dockerfile; verify real behavior and runtime health.

