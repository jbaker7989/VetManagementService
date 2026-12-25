# Plan and analysis

Read the constitution, the round 8 plan (section "#86" and contract K1) and issue #86 before planning.

## Design
- **`lib/envConfig.js` (new, K1).**
  - `positiveIntEnv` exactly as K1 specifies. A value must match `^(?:0|[1-9][0-9]*)$`, be a safe integer
    and lie in `[min, max]`.
  - `ENV_LIMITS` is one frozen table of `{ fallback, min, max }` for the eight settings, so the code, the
    tests and the docs share one source.
  - `intSetting(env, name)` reads a table entry through `positiveIntEnv`.

  | Setting | Default | Range |
  |---|---|---|
  | `BACKUP_INTERVAL_MS` | 3600000 | 100 to 2147483647 |
  | `VET_RECOVERY_INTERVAL_MS` | 60000 | 100 to 2147483647 |
  | `SHUTDOWN_TIMEOUT_MS` | 10000 | 100 to 600000 |
  | `APPROVAL_TIMEOUT_MS` | 300000 | 1000 to 86400000 |
  | `BACKUP_MAX_CHANGES` | 5000 | 1 to 1000000 |
  | `BACKUP_RETENTION_DAYS` | 30 | 1 to 3650 |
  | `BACKUP_MAX_SAFETY_SNAPSHOTS` | 20 | 1 to 10000 |
  | `BACKUP_MAX_SNAPSHOTS` | 1000 | 1 to 100000 |

- **`server.js` (`start()` defaults only, plus the import).** The three defaults call `intSetting`. They run
  before `resolveListenPort`, and the existing `try { start() } catch` logs the message and exits 1.
- **`lib/agentSession.js` (one line, plus the import).** `APPROVAL_TIMEOUT_MS` is read at module load, so an
  invalid value stops `server.js` and the MCP entry points before anything serves.
- **`lib/store.js` (the `changeLimit` line, plus the import).** An injected `maxChanges` still wins.
- **`lib/backups.js` (settings parsing only).** `backupConfig` reads through `intSetting`. Its local
  `DEFAULTS` moved into `ENV_LIMITS`. On failure it rethrows
  `"<name> must be a positive integer from 1 to <max>"`, which keeps the #80 message (its tests match the
  prefix) and adds the range.
- **Docs.** `.env.example` and the README env table give each range. `VET_RECOVERY_INTERVAL_MS` gets its
  first README row.
- **Tests.** `test/strict-env.test.js` (new). `test/docker/pipeline.docker.test.js` asserted the literal old
  `Number(process.env.SHUTDOWN_TIMEOUT_MS) || 10 * 1000` line; it now asserts the `intSetting` call and the
  10 s default.

## Checklist and analyze
- [x] Every variable in the issue is covered, plus the three #80 settings (K1).
- [x] No default changes, so behaviour with unset or documented values is the same.
- [x] Every existing test value is inside the new ranges (`BACKUP_INTERVAL_MS=150`,
      `VET_RECOVERY_INTERVAL_MS=100`, `SHUTDOWN_TIMEOUT_MS=5000`, #80 values up to 50).
- [x] `lib/eval/runner.js` and `test/eval-session-isolation.test.js` set `BACKUP_INTERVAL_MS=0` for workers
      that never call `start()`, so they are unaffected. They are outside this story's files and were left
      as they are (noted in converge.md).
- [x] No new route, dependency, prompt or storage schema change.
