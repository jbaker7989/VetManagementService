# #86 Bug: strict timing and retention values

Issue: https://github.com/jbaker7989/VetManagementService/issues/86 (Bug, P2, 2 pts)
Binding contract: round 8 K1 (`docs/product/02-planning-and-alignment/plan-dev-round-8.md`).

## Problem
Timing and retention settings were parsed with `Number(x) || default`. Zero and text silently fell back to
the default, and negative values were accepted:
- `BACKUP_INTERVAL_MS`, `SHUTDOWN_TIMEOUT_MS`, `VET_RECOVERY_INTERVAL_MS` (`server.js` `start()`). A negative
  interval makes `setInterval` fire about every 1 ms: a snapshot or recovery storm against the database.
- `APPROVAL_TIMEOUT_MS` (`lib/agentSession.js`).
- `BACKUP_MAX_CHANGES` (`lib/store.js`).
- The #80 settings `BACKUP_RETENTION_DAYS`, `BACKUP_MAX_SAFETY_SNAPSHOTS` and `BACKUP_MAX_SNAPSHOTS` were
  already strict but had their own parser and no upper bound below 10^9.

## Acceptance criteria
1. **AC1: one helper (K1).** `lib/envConfig.js` exports
   `positiveIntEnv(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {})`. Unset or blank
   returns `fallback`. Otherwise it returns the integer or throws
   `Error("<name> must be an integer from <min> to <max>")` for a non-integer, a value out of range, `0` when
   `min >= 1`, a negative number, `abc` or `1e999`.
2. **AC2: applied to every variable.** All eight settings above read through the helper with a sensible
   `min` and `max`. The #80 settings keep their "`<name>` must be a positive integer" message and tests.
3. **AC3: documented.** `.env.example` and the README env table give each range.
4. **AC4: tests.** Each variable rejects `-1`, `0`, `abc` and `1e999`, and accepts unset, blank and the default.
   An invalid value stops `node server.js` before it listens.

## Clarify
- **Blank** means empty or whitespace only. A value with digits and surrounding whitespace (`" 5"`) is
  invalid, as #80 already required.
- **Plain decimal only.** No sign, fraction, exponent, hex, leading zero or non-ASCII digit.
- **Timer maximum.** Node replaces a delay above 2^31-1 ms with 1 ms, which is the same storm as a negative
  value, so no timer setting may exceed 2147483647.
- **Timer minimum.** 100 ms. Existing end-to-end tests use 100 and 150 ms intervals, and 100 ms is far from
  a tight loop.
- **Defaults are unchanged.**

## Out of scope
- The round 8 storage settings (#136, K4). Claude moves them onto the helper when merging #136.
- `VET_WORKFLOW_LEASE_MS` and the other strict settings that already refuse bad values (`RX_CONSULT_PER_HOUR`,
  `RX_WEIGHT_MAX_AGE_DAYS`, `OFFICE_CHARGE_RATE`).
