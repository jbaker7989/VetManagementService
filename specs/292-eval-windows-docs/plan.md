# Plan: #292 (AC3)

## Changes
- `test/helpers/evalReplay.js`:
  - export `replayProcessGroup(platform = process.platform)` returning `{ detached, killTarget(pid), reapGroup }`; `runReplay` and `killGroup` use it. Results are identical to the inline `process.platform !== 'win32'` checks it replaces.
  - a "Windows limitation (#292)" comment directly above `runReplay`.
- `scripts/eval.js`: a comment beside the SIGINT/SIGTERM handlers (comment only).
- `docs/devops/eval-suite.md`: a "Platform notes (#292)" section after the worker start-up paragraph.

## Tests (`test/eval-windows-limitation.test.js`)
- **Unit (AC3):** `replayProcessGroup` for `linux`, `darwin` and `win32`; the comment above `runReplay` names the limitation.
- **Integration (AC3):** `runReplay` in a child Node process with `process.platform` stubbed to `win32`, against a fake CLI that forks a grandchild: the CLI is killed, the replay's `tmpDir` removed, the grandchild survives; the same run on POSIX kills it. The comment states the surviving worker and `%TEMP%`.
- **End-to-end (AC3):** the real `scripts/eval.js --replay`, hard-killed (SIGKILL to the CLI only, as `runReplay` does on Windows) after its first case: every worker exits by itself, at most one case directory and always the compile cache are left. `docs/devops/eval-suite.md` has a Platform notes section that states these and the operator's clean-up.

## Gates
New test file; existing tests of the touched modules (`test/eval-replay-timing.test.js`, `test/eval-interrupt-cleanup.test.js`); `node scripts/audit-gate.js`; `git diff --check r24/plan...HEAD`. No PostgreSQL (nothing here touches storage).
