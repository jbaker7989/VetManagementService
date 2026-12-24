# Analyze

Preimplementation: specification, plan and tasks covered all issue AC with unit, real-boundary integration and normal-entry E2E evidence; no code or schema migration assumed.

Post-implementation (developer): only package-lock.json changed outside tests/evidence. The three graph tests (one per level) failed on the baseline for the current affected graph and pass after the fix; behavior-preservation tests pass before and after. Risks reviewed:

- Old tests asserted obsolete residuals/ranges: rebuilt from the current audit; df68396 lock not reused.
- pi 1.10 -> 1.11 minor bump inside ^1.10.0 is required by npm to reach minimatch 11.0.13 (pi pins exact versions). Full Node, browser and replay suites pass; reviewer should still look at pi 1.11 release notes for runtime behavior changes not covered by deterministic tests (live provider paths are not exercised).
- npm 12 install-scripts policy blocks protobufjs/esbuild/fsevents scripts identically before and after; Docker image npm may differ.
- Hoisted @types: production @types set unchanged; Dockerfile already removes it; no Docker change made.
- Residual semver GHSA-rfgr-cjwv-66j6 (moderate) needs upstream pi or a package.json override; not hidden by the allowlist: security/audit-allowlist.json is unchanged (21 historical entries, none for semver) and the gate applies 0 of them after the patch. The now-unneeded historical entries are left for the allowlist owner; removing them is outside #67.

Status: developer GREEN. Independent gates, review and final converge pending; no acceptance claimed for them.

Upstream reconciliation: the fixes independently reached main 87c31e0 through Dependabot #122/#123, merged by another actor. The #67 delta against current main is the 12 regression tests plus evidence. The range guard is updated to the current-main ranges, with RED/GREEN on the upstream-merged tree. The child itself is not merged with upstream, to keep the cherry-pick simple.

## Codex final local analyze

Requirements, clarified contracts, tasks, implementation and tests reconcile with the batch converge artifact. Each item has distinct NEW unit, real-boundary integration and normal-entry E2E coverage with RED evidence. Final independent Node 763, browser 27, Docker 19, clinical replay 36 and Rx replay 23 pass; security gate passes with one documented moderate advisory, no exception expansion. Review defects were sent to Claude and fixed RED-first. External publication/CI results are maintained separately before Complete.
