# Convergence: #86

Branch: `jbaker7989/r8-86` (based on the round 8 plan commit 601e1c2). Runtime: Node 24, ESM, real node:sqlite.

## Acceptance and analysis

| Criterion | Evidence | Result |
| --- | --- | --- |
| AC1: one helper (K1) | `lib/envConfig.js` `positiveIntEnv` with the exact K1 signature and message; two unit tests cover fallback, bounds, `min: 0`, and 14 kinds of bad input | Met |
| AC2: applied to every variable | `ENV_LIMITS` covers all eight settings; `server.js` `start()` defaults, `lib/agentSession.js`, `lib/store.js` `changeLimit` and `lib/backups.js` `backupConfig` read through `intSetting`; integration tests for `createStore` and agent-session load | Met |
| AC3: documented | `.env.example` comment and README table row give each range; a unit test reads both against `ENV_LIMITS` | Met |
| AC4: tests | Each setting rejects `-1`, `0`, `abc`, `1e999` (unit, and 32 `node server.js` spawns end to end) and accepts unset, blank and its default (unit, and two server starts) | Met |

Three test levels: unit (`#86 unit:` x6), integration (`#86 integration:` x2), end-to-end (`#86 end-to-end:` x2),
all in `test/strict-env.test.js`.

## Verification

| Command | Result |
| --- | --- |
| `node --test test/strict-env.test.js` | 10/10 passed (red first: 1 passed, 9 failed, see `tasks.md` and `evidence/red.log`) |
| `npm test -- --test-concurrency=2` | 1026 tests: 1025 passed, 0 failed/cancelled/skipped, 1 existing todo; 104.4 s |
| `npm run test:eval -- --replay` | 36/36, capture 100%, safety 100% |
| `npm run test:eval -- --suite rx --replay` | 24/24, every Rx metric 100% |
| `npm run test:archive` | 16/16 passed |
| `node --test --test-name-pattern=Story test/docker/pipeline.docker.test.js` | 3/3 passed (the edited static assertion and the Compose deploy rehearsal) |

## Deviations from the plan
- **Helper location.** The issue suggests `lib/startupChecks.js`; K1 names `lib/envConfig.js`, which is used.
- **Extra exports.** `lib/envConfig.js` also exports `ENV_LIMITS` (defaults and ranges) and
  `intSetting(env, name)`, so code, tests and docs share one table. Additive to K1. `positiveIntEnv` is
  exactly as K1 says.
- **#80 message.** K1 says to keep the #80 messages. `backupConfig` rethrows
  `"<name> must be a positive integer from 1 to <max>"`: the #80 text with the range added, because a value
  above the new maximum is a positive integer and the old message alone would mislead. The #80 tests match
  the prefix and pass unchanged.
- **New upper bounds on the #80 settings.** The old parser allowed up to 999999999. They are now
  `BACKUP_RETENTION_DAYS` 3650, `BACKUP_MAX_SAFETY_SNAPSHOTS` 10000 and `BACKUP_MAX_SNAPSHOTS` 100000. A
  deployment above those now stops at startup with a clear message.
- **Import lines.** `server.js`, `lib/agentSession.js`, `lib/store.js` and `lib/backups.js` each gained one
  import of `lib/envConfig.js`, needed for the listed one-line changes.
- **`test/docker/pipeline.docker.test.js`.** It asserted the literal old `SHUTDOWN_TIMEOUT_MS` line in
  `server.js`. It now asserts the `intSetting` call and the 10 s default (a test file, within "tests").
- **README.** `VET_RECOVERY_INTERVAL_MS` had no README row; one was added with its range.

## Left as is
- `lib/eval/runner.js` and `test/eval-session-isolation.test.js` set `BACKUP_INTERVAL_MS=0` for workers that
  never call `start()`, so the value is never read. It would now be invalid if it were. Outside this story's
  files, so it was not changed; Claude may drop it at integration.
- The #136 storage settings move onto `positiveIntEnv` at integration (K1).
