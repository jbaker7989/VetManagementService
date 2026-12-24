# #67 developer evidence (Claude, child worktree `jbaker7989/compatible-patches-67`)

Base: shared plan commit 6505c0d (main 0a342a7). Node v24.20.0, npm 12.1.0, macOS. Lockfile SHA-256 before
`335d93ba6bdb4c64312bb8663516557510f596a38a36515d1b0fe02ca22bb560`, after
`d6e6c785cd6d20bee66abb556f5edc2b50528a97bf60833a893900d1c370d790`.

| Step | Command | Result | Log |
| --- | --- | --- | --- |
| Baseline install | `npm ci` | exit 0 | baseline-npm-ci.log |
| Baseline audit | `npm audit --omit=dev --json` | exit 1; 9 packages (3 high, 5 moderate, 1 low); identical to Codex baseline | pre-fix-audit.json, pre-fix-audit.exit |
| RED (before lock change) | `node --test test/dependency-{security,compatibility,entrypoints}.test.js` | 11 tests: 8 pass, 3 fail, exit 1 (expected: one graph test per level) | red.log |
| Fix | `npm audit fix` (no `--force`) | exit 1 only because the semver residual has no compatible fix; package.json untouched; lock identical to an isolated `--package-lock-only` dry run | audit-fix.log |
| Lock delta | per-node version diff | 17 nodes changed, 0 added, 0 removed | lockfile-version-changes.txt |
| Fresh install | `rm -rf node_modules && npm ci` | exit 0 | fresh-npm-ci.log |
| Post audit | `npm audit --omit=dev --json` | exit 1; 2 moderate (semver + its pi parent), 0 high/critical | post-fix-audit.json, post-fix-audit.exit |
| Advisory delta | pre vs post IDs | 29 resolved, 1 residual, 0 new | advisory-delta.txt, advisories.md |
| Gate | `node scripts/audit-gate.js` | exit 0; the gate's applied-exceptions table is empty (0 applied, baseline applied 7: 4 MCP SDK, 1 body-parser, 2 fast-uri). security/audit-allowlist.json is unchanged and still holds 21 historical entries, none for semver | post-fix-audit-gate.log |
| GREEN | same 3 files | 11/11 pass, exit 0 | green.log |
| Drift probe | baseline lock + patched node_modules, reproducibility test only | fails as designed (pi 1.11 installed vs 1.10 locked), then lock restored | drift-detection.log |
| Node suite | `npm test` | 718 pass / 0 fail / 0 skip (707 baseline + 11 new) | npm-test.log |
| Browser | `QA_CHROME=… npm run test:browser` | 25 pass / 0 fail | test-browser.log |
| Clinical replay | `npm run test:eval -- --replay` | PASS 36 cases, capture/safety 100% | eval-replay.log |
| Rx replay | `npm run test:eval -- --suite rx --replay` | PASS 23 cases, all metrics 1.0 | eval-rx-replay.log |
| Docker | not run by this worker | Codex owns the shared image run (baseline 19/19). Production `@types/*` set is unchanged by this lock (`@types/node@26.4.0`, `@types/retry@0.12.0` before and after), and the Dockerfile already removes them after `npm ci --omit=dev`; the prior df68396 packaging failure was not reproduced and no Docker change was made | — |

## Dependency update delta (all production, all inside package.json ranges)

- `@modelcontextprotocol/sdk` 1.30.0 → 1.32.3 (direct, `^1.30.0`): fixes 6 SDK advisories.
- `body-parser` 2.3.0 → 2.4.0, `fast-uri` 3.1.6 → 3.1.9, `hono` 4.13.5 → 4.13.28, `@hono/node-server` 2.1.1 → 2.1.13,
  `ip-address` 10.7.0 → 10.7.8: transitive security fixes.
- `@earendil-works/pi-coding-agent` and its exact-pinned family (`pi-agent-core`, `pi-ai`, `pi-codemode`, `pi-mcp`,
  `pi-schema`, `pi-telemetry`, `pi-tui`) 1.10.0 → 1.11.0 (minor, inside `^1.10.0`): chosen by npm because pi 1.10.0
  pins `minimatch` 11.0.9 exactly; 1.11.0 pins 11.0.13 (fixes GHSA-3924-r96c-gp9w). Its remaining exact pins are
  unchanged (semver 7.8.5 still pinned). `minimatch` 11.0.9 → 11.0.13 and `@isaacs/nonrecursive-glob-match`
  1.1.9 → 1.1.10 follow from it.
- `jwa` 2.0.1 → 2.0.2: patch refresh npm made while re-resolving (no advisory).
- No major upgrade, no zod/pi major change, no added or removed packages. Overlaps Dependabot #121 (pi 1.11 + SDK 1.32.3,
  generated against an older pi 0.84 main, so its lock is stale) and #122 (SDK 1.32.3 plus a package.json range bump);
  both were inspected only, not merged or modified. This lock reaches SDK 1.32.3 without changing the `^1.30.0` range.

## npm 12 install-scripts policy limitation

npm 12.1.0 blocks install scripts not covered by `allowScripts`: `esbuild@0.28.2` (dev), `fsevents@2.3.3` (dev, optional,
macOS) and `protobufjs@7.6.6` postinstall are blocked identically before and after this change (baseline-npm-ci.log,
fresh-npm-ci.log). Tests pass with them blocked. The Docker `node:24-slim` image ships its own npm version, which may
apply a different script policy; Codex's Docker run is the evidence for that path. No `.npmrc`/package.json change made.

## Followup after Codex review (integration 3b5f0f9)

- Allowlist wording corrected: security/audit-allowlist.json is unchanged (21 historical entries). The gate applied 7 at baseline and applies 0 after the patch (followup-audit-gate.log, exit 0).
- Added `67 integration AC4: the installed pi session runtime runs a tool call and reply offline, without network or credential reads`. It passes on pi 1.10.0 (pi-session-baseline-pi110.log, run by temporarily installing the baseline lock and then restoring it with npm ci) and on pi 1.11.0, so it found no pi 1.11 regression and needed no production change. Fixture boundary: faux scripted provider, and the test mirrors agentSession's createAgentSession call rather than calling getOrCreateSession.
- Focused: 12/12 (followup-green.log). npm test: 719/719 (followup-npm-test.log).
