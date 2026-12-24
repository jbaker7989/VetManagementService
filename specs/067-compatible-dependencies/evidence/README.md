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

## Upstream reconciliation (main 87c31e0)

While the batch ran, another actor merged Dependabot #122 and #123 into main (fetched 87c31e0b295f578f2a49c8bee34cb4cb8315df73). Main independently reached the same security fixes. Its production package versions and entire package-lock.json equal #67's patched lock (5a69f44); the only difference is the root ranges that upstream changed in package.json: `@earendil-works/pi-coding-agent` ^1.10.0 -> ^1.11.0 and `@modelcontextprotocol/sdk` ^1.30.0 -> ^1.32.3. Codex merged main into the integration branch normally (9abbf3e). No PR or Dependabot branch was merged or edited by the batch.

New baseline semantics: against current main, #67 contributes 12 new regression tests plus evidence, not a net new dependency patch. The original RED/GREEN and pre/post audit evidence above (against 0a342a7) is preserved unchanged and remains the record that the compatible fix resolves the 29 advisories. The range guard `67 unit AC1: package.json ranges are preserved and every direct dependency resolves inside its declared range` now pins the fetched current-main ranges (^1.11.0, ^1.32.3). Still no #67-authored range change; any later change must update the guard deliberately.

- RED: upstream-range-red.log. This is a scratch `git archive` of 9abbf3e after npm ci (pi 1.11.0, SDK 1.32.3) running the guard as committed in f4b3455: 11 pass, 1 fail (the range guard, ^1.10.0/^1.30.0 expected), exit 1. Codex's own RED is specs/batch-37-40-67/evidence/upstream-range-red.log.
- GREEN: upstream-range-green.log. Same tree with the updated guard: 12/12, exit 0.
- In this child (not merged with upstream, package.json still has the 0a342a7 ranges), the updated guard fails as expected (upstream-range-child-prerebase.log). The delta is meant to be cherry-picked onto the integration branch.
- A fresh final production audit on the integrated head is still required (Codex). The semver residual (GHSA-rfgr-cjwv-66j6) is unchanged: pi 1.11.0 still pins semver 7.8.5.

## Exact-head CI timing races (PR #124 head 4a24a04, CI run 51582894747)

Two older, scheduling-sensitive tests failed on a loaded runner. The previous head e1e58b4, whose production code is identical, passed (CI 51582358698). Both failures were the production code correctly failing closed, so the fix is in the test fixtures only. No production code, default lease or approval timeout, safety threshold, lock or package file changed. No test was skipped or retried, and no assertion was removed.

1. `integration: medication proposal stays pending until expire, isolated by creator` (test/mcp-approval.test.js)
   - Cause: the gate's 100 ms expiry timer starts when the proposal is created. The test then makes four real HTTP/store round trips before asserting `pending`. On a slow runner those took longer than 100 ms, so the proposal had correctly expired (CI: actual `expired`, expected `pending`).
   - RED: timing-mcp-approval-red.log. The original test under controlled load, a scratch `--import` preload that busy-waits 40 ms per server request, fails with the same `expired` vs `pending`.
   - Fix: the expire case runs on a controlled clock. `t.mock.timers` mocks `setTimeout` and `Date`, starting immediately before the proposal POST. These are the gate's real expiry timer and the pending-store TTL clock. Time moves only when the test ticks it.
     - The same pending, creator-isolation, review-queue and no-write assertions run first.
     - New boundary checks: 1 ms before the 100 ms TTL the proposal is still `pending` and still in the review queue; after the TTL tick it is `expired`, has left the queue, and has written nothing.
     - The audit disclosure assertions are unchanged.
     - Requests in this case use a `node:http` helper without keep-alive (`nodeFetch`), because `fetch` (undici) schedules on the global `setTimeout` and stalls under mocked timers.
     - The approve and reject cases are unchanged.
   - GREEN: timing-mcp-approval-green.log, under the same 40 ms load and under 250 ms per request.
2. `C2L e2e: MCP heartbeats keep a connection open; …` (test/cycle2-lease.test.js)
   - Cause: a 300 ms test lease with a heartbeat every 100 ms, while three MCP children start. On a loaded runner connection A's heartbeat was delayed past its lease, so A was correctly fenced and exited (`MCP error -32000: Connection closed`). After that the fixed 900 ms sleep could not tell the cause.
   - RED: timing-cycle2-lease-red.log. An evidence-only copy of the original test SIGSTOPs A for 400 ms after B and S stop, and A is fenced (`Not connected`).
   - Fix:
     - The test lease is 1500 ms (`VET_WORKFLOW_LEASE_MS`; the production default of 30 s is untouched), so the heartbeat every 500 ms tolerates about 1 s of starvation.
     - The fixed sleep is replaced by a bounded wait on the store's actual lease rows, read in one transaction. It waits until the store clock is past both B's and S's `expiresAt` while A is live.
     - New assertions: B's (SIGKILL) and S's (SIGSTOP) `expiresAt` never advance and stay `held` until recovery. A's `expiresAt` advanced past their deadline, and at least one A renewal was observed.
     - Every later check is unchanged: A's real MCP `list_patients` after the stall, no run end without recovery, the next MCP start recovering exactly B and S as `lease_expired` by the recovery principal, S fenced with no clinic data and exiting, nothing after S's recovered end, A's single normal end, clean protocol stdout, and no data in stderr.
   - GREEN: timing-cycle2-lease-green.log, with the same injected stall at 400 ms and 800 ms.
   - Control: timing-cycle2-lease-control-overlease.log. With a 2500 ms stall, longer than the lease, the fixed test fails ("A is live when B and S stop"). Production still fails closed and the new assertions detect it.

Why the fixture change is valid: the tests asserted wall-clock ordering that the system never promised under CPU starvation. The expire test now controls the very timers that implement expiry, so pending-before-expiry is deterministic and the expiry boundary is tested to the millisecond. The lease test keeps real processes, real SQLite fencing, a real heartbeat and real SIGKILL/SIGSTOP. It now observes expiry on the persisted lease rows instead of assuming it from elapsed time, with a bounded margin that is still a short, sub-default lease.

Runs:
- Focused (both files, 34 tests), 5 consecutive runs: 34/34 each (timing-focused.log).
- Under synthetic CPU load (10 busy processes = hw.ncpu), 3 runs: 34/34 each (timing-focused-cpu-load.log).
- `npm test` in this child: 718/719 (timing-npm-test.log). The one failure is the expected range guard, because this child's package.json predates upstream #122/#123 (see Upstream reconciliation).
- `npm test` on a scratch `git archive` of integration head 5735c37 with this delta's two test files: 763/763, exit 0 (timing-npm-test-integration.log).
