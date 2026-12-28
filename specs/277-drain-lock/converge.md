# Converge #277

**Branch:** `r23/277-drain-lock`, from `r23/plan` (a8b3a3e). **Production change:** `scripts/rolling-deploy.js` only. **Docs:** the runbook's rolling-deploy section.

## Result per AC
| AC | Status | Evidence |
| --- | --- | --- |
| AC1 | Met. All four actions take the proxy `mkdir` lock after the proxy lookup and before anything else. A command that finds it held changes nothing and is refused with the holder's command, host, PID and start time, plus a pointer to the runbook's stale-lock steps | unit 1 to 6, integration 2 and 3, e2e; `evidence/green.log` |
| AC2 | Met. Two drains at once: exactly one goes ahead and the pool keeps a ready replica, through the CLI with real `mkdir` and through the real Docker replica stack | integration 1, e2e; `evidence/green.log` |

## Drift from the plan and the issue
- **The reported race doesn't reproduce on the base.** #181's `mkdir` lock already serialises the commands (`evidence/drain-lock-repro.log`, section 1; the red e2e run also had exactly one winner). The fix targets the proven defects: the generic refusal, the anonymous stale lock, and a release that could hide the command's error or remove a lock that was no longer its own.
- **The unit tests use temp files.** The fake proxy runner in `test/helpers/fake-rollout-docker.js` keeps its state in a temp directory and runs the lock's `sh` as a real process. The unit tests call `main()` in-process with that runner. The integration tests run separate CLI processes.
- **No `--break-lock`.** It was optional, and it can't check a holder's liveness on another host (`clarify.md` item 4).
- **The old runbook command no longer works on a new lock.** `rmdir roll.lock` fails once the lock holds a record. The runbook now uses `rm -f holder && rmdir`, which also clears old empty locks.
- **E2E app image.** The e2e uses a synthetic `/readyz` image instead of building the real app, which keeps it to about 15 seconds. The proxy, routing scripts, volume, Compose file and PostgreSQL are real.

## Not changed
No behaviour-digest inputs (`lib/tools.js`, prompts, skills, `agent-home/settings.json`, `lib/rxAgent.js`, `lib/rx/`). No PostgreSQL fixture pool. No files outside `scripts/rolling-deploy.js`, the runbook, `test/` and this folder.
