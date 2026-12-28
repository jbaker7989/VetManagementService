# Plan #277

## Design
`scripts/rolling-deploy.js`:
- Export `main(argv, { run })`, where `run` is an `execFile`-shaped runner and defaults to the real one. The CLI path is unchanged.
- **Acquire** with one `docker exec <proxy> sh -c ACQUIRE rollout-lock LOCK RECORD`:
  `mkdir` succeeds → write `holder`, print `acquired`; the directory exists → print `held` and the record; otherwise exit 1.
  The record is passed as a positional argument, never interpolated into the script.
- On `held`, throw the FR3 message. `describeHolder()` validates every field against a strict pattern before showing it.
- **Release** with `sh -c RELEASE rollout-lock LOCK RECORD`: remove `holder` and `rmdir` only if the stored record equals ours. Otherwise print `foreign` and throw.
- Use `try / catch / finally`, so a failed release logs a pointer instead of replacing the command's own error.

`docs/devops/production-runbook.md`: a new "Rollout lock and stale-lock steps (#277)" subsection at the end of
"Rolling deploys for replicas (#181)". It replaces the old `rmdir`-only paragraph, which would fail now that the
directory holds a record.

## Tests
- **Unit** (`test/drain-lock-unit.test.js`, 6): in-process `main()` with the fake runner. The lock comes first and is released last for every action; it's released on failure and a failed release doesn't hide the error; a held lock is refused with the exact message and nothing else runs; the record's fields contain no secrets and a foreign lock is kept; malformed records are never echoed; the runbook documents the steps.
- **Integration** (`test/drain-lock-integration.test.js`, 3): real CLI processes against `test/helpers/fake-rollout-docker.js`, whose proxy runs real `mkdir`, `rmdir` and `sh` in a temp volume. Two drains run at once and exactly one goes ahead; four mixed commands are serialised; a SIGKILLed holder is named, and the runbook steps clear the lock.
- **E2E** (`test/docker/277-drain-lock.docker.test.js`, 1): the real `docker-compose.replicas.yml` stack (nginx, routing volume, PostgreSQL 16) with a synthetic `/readyz` app image. Two drains run at once: exactly one drains, the other is refused with the message, the pool keeps the survivor, which serves `/routed/readyz`, and no lock is left.

## Risks
- The `#182` preflight work in round 20 also edits `main()`. Whichever round merges second rebases. The lock block is self-contained.
- BusyBox `sh` in `nginx:stable-alpine` runs the acquire and release scripts. The e2e covers it.
