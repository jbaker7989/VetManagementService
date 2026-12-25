# Tasks and acceptance mapping

- [x] Read the constitution, the round 8 plan (#86, K1) and issue #86.
- [x] Write failing tests in `test/strict-env.test.js`:
  - Unit: `positiveIntEnv` returns the fallback for unset and blank, and integers in range (AC1).
  - Unit: `positiveIntEnv` throws the K1 message for `-1`, `0`, `abc`, `1e999`, fractions, signs, whitespace,
    hex, exponents, leading zeros, non-ASCII digits and unsafe integers, and for out-of-range values (AC1).
  - Unit: each of the eight settings rejects `-1`, `0`, `abc`, `1e999` and `max + 1` (and `min - 1` where
    `min > 1`), and accepts unset, blank, its default, `min` and `max` (AC2, AC4).
  - Unit: timer settings stay inside 100 ms to 2^31-1 ms (AC2).
  - Unit: `backupConfig` uses the ranges and keeps "must be a positive integer" (AC2).
  - Unit: `.env.example` and the README table give each range (AC3).
  - Integration: `createStore` refuses an invalid `BACKUP_MAX_CHANGES` and rotates the change log at a valid
    one (AC2).
  - Integration: loading `lib/agentSession.js` refuses an invalid `APPROVAL_TIMEOUT_MS` (AC2).
  - End-to-end: `node server.js` exits non-zero without listening for each of the eight settings set to
    `-1`, `0`, `abc` and `1e999` (32 spawns) (AC4).
  - End-to-end: `node server.js` starts with all eight blank and with all eight at their defaults (AC4).
- [x] Run red and record the evidence (below).
- [x] Implement `lib/envConfig.js` and wire `server.js`, `lib/agentSession.js`, `lib/store.js` and
      `lib/backups.js`.
- [x] Update `.env.example`, `README.md` and the static `SHUTDOWN_TIMEOUT_MS` assertion in
      `test/docker/pipeline.docker.test.js`.
- [x] Run every required suite and converge.
- [x] One local commit with the required co-author line. No push, PR or issue changes.

## Failing-first evidence

`node --test test/strict-env.test.js` with `lib/envConfig.js` containing only `export {};` (so each test fails
on its own): **10 tests, 1 passed, 9 failed.** Full output in `evidence/red.log`.
- The six unit tests: `TypeError: envConfig.positiveIntEnv is not a function`, `ENV_LIMITS covers exactly the
  #86 settings` (empty table), and `ENV_LIMITS` missing (`Cannot destructure property 'min' of ... undefined`).
- Integration `createStore`: fails building the expected message because `ENV_LIMITS` is missing.
- Integration agent session: `APPROVAL_TIMEOUT_MS=-1 must fail`. The module loaded with a negative timeout.
- End-to-end refusal: `BACKUP_INTERVAL_MS=-1` **started the server**; the test had to stop it with SIGTERM
  (`'SIGTERM' !== null`).
- The "starts with blank and default values" end-to-end test passed, as expected: it is the regression
  baseline that the fix must keep.

## Green

`node --test test/strict-env.test.js`: **10 tests, 10 passed.** Final suite counts are in `converge.md`.
