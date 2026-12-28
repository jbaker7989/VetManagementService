# Converge: #292 The eval CLI leaves its worker and temp directory behind on SIGTERM

**Base:** `r24/plan` (`1c6fd50`). **Branch:** `r24/292-eval-windows-docs`. **Red commit:** `41cb24b`.

## Reproduction (proven on the base)
`evidence/reproduction.log`, with `evidence/reproduce-kill-path.mjs` and `evidence/reproduce-hard-kill.mjs`:
- **The kill path.** `runReplay` against a fake CLI that forks a grandchild, with a 1.5 s deadline. On POSIX the grandchild dies with the group. With `process.platform` stubbed to `win32` the deadline fires, the CLI is killed and its `tmpDir` removed, but the grandchild stays alive. The `ReplayError` still says "its process group was killed".
- **The consequence.** The real `scripts/eval.js --replay`, killed after its first case with SIGKILL to the CLI's PID only (what `runReplay` does on Windows; `TerminateProcess` is as uncatchable). Three runs: the workers outlive the CLI for 1.2 to 1.5 s, the spares remove their own directories, the compile cache is always left and the running case's directory is left in one run of three.
- **The documentation.** No mention of Windows in `docs/devops/eval-suite.md`, `test/helpers/evalReplay.js`, `lib/eval/workerPool.js` or `scripts/eval.js`.

The claimed limitation is the defect. AC1 and AC2 were delivered by round 22 validation V1 (PR #303) and are not changed.

## Change
- **`test/helpers/evalReplay.js`:**
  - `replayProcessGroup(platform)` names the platform choice (`detached`, `killTarget`, `reapGroup`). `runReplay` and `killGroup` use it, with the same results as the three inline `process.platform !== 'win32'` checks it replaces.
  - A "Windows limitation (#292 AC3)" comment directly above `runReplay`: only the CLI is killed, as a hard kill, so its SIGINT/SIGTERM clean-up never runs; the workers can outlive it; `os.tmpdir()` ignores `TMPDIR` on Windows, so the leftovers are in `%TEMP%`; the error message's wording.
- **`scripts/eval.js`:** a comment beside the signal handlers (only a console Ctrl-C reaches them on Windows). Comment only.
- **`docs/devops/eval-suite.md`:** "Platform notes (#292)": what is and isn't cleaned up on Windows, where the leftovers are, and what an operator should do.
- **Not changed:** `lib/eval/workerPool.js`. `abortSync` kills each worker by its own PID and retries `rmSync`, so it has no Windows limitation of its own (`clarify.md` 2). No behaviour-digest input is touched (`clinicalBehaviorFiles()` lists none of these files).

## AC results
| AC | Unit | Integration | E2E | Result |
| --- | --- | --- | --- | --- |
| AC1 | — (round 22 V1: `test/eval-interrupt-cleanup.test.js`) | — | — | Delivered before this round |
| AC2 | — | (round 22 V1: `test/eval-interrupt-cleanup.test.js`) | — | Delivered before this round |
| AC3 | `292 unit (AC3): runReplay uses a process group on POSIX and only the CLI's PID on win32, and says so above runReplay` | `292 integration (AC3): on win32 runReplay kills the CLI and removes its tmpDir, but a forked worker survives, as documented` | `292 end-to-end (AC3): a CLI-only hard kill of the real eval replay leaves the documented leftovers, and the eval-suite doc says what to do` | Met |

All three tests are in `test/eval-windows-limitation.test.js`. Windows itself is emulated: the integration test stubs `process.platform`, and the end-to-end test reproduces the Windows kill on POSIX. Neither can show `os.tmpdir()` reading `%TEMP%`, which is Node's documented behaviour.

## Evidence
- `evidence/red.log`: 0 of 3 pass. The unit test fails because `replayProcessGroup` doesn't exist. The integration and end-to-end tests pass every behaviour assertion and then fail on the missing comment and the missing Platform notes section.
- `evidence/green.log`: 16 of 16, covering the new file, `test/eval-replay-timing.test.js` and `test/eval-interrupt-cleanup.test.js`. The first green run failed the e2e test on a bug in the test's own section parser. It is fixed, and no assertion was changed.
- `evidence/gates.log`: `test/eval-replay.test.js` 5 of 5; the new tests 3 of 3 three times; two mutations, each turning its test red; the audit gate (exit 0, no advisories); and `git diff --check`.

## Findings not fixed
- **F1 (nit):** on Windows, `runReplay`'s timeout and abort messages say "its process group was killed and its temporary files removed", which isn't true there. This is documented, not changed, because the plan says not to change behaviour. Proposed issue: "runReplay's error message claims a process-group kill on Windows". AC: the message names what was killed on each platform.
- **F2 (low):** on Windows a hard-killed run leaves `%TEMP%\vetscribe-eval-cache-*`, and sometimes one case directory, with nothing sweeping them later. Proposed issue: "Sweep stale eval temp directories on Windows". AC: a run removes `vetscribe-eval-*` directories older than a set age whose owner isn't alive. Not urgent: no Windows CI or operator runs today.
