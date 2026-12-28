// #86 (K1): strict integer settings. Unset or blank means the default; anything else must be a plain decimal
// integer inside [min, max], or startup stops with "<name> must be an integer from <min> to <max>". Before,
// `Number(x) || default` silently replaced zero and text with the default and accepted negative values, so a
// negative interval became a 1 ms snapshot or recovery loop.

// Plain ASCII decimal digits, no sign, exponent, fraction, whitespace or leading zero.
const DECIMAL = /^(?:0|[1-9][0-9]*)$/;

// Operator diagnostics can safely show the setting name and configured bounds.
export class InvalidIntegerSetting extends Error {}

export function positiveIntEnv(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const value = DECIMAL.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new InvalidIntegerSetting(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

// The largest delay setTimeout/setInterval honour; above it Node fires after 1 ms.
const MAX_TIMER_MS = 2 ** 31 - 1;

// Every timing and retention setting, its default and its range. Documented in .env.example and README.md.
export const ENV_LIMITS = Object.freeze({
  // Timers. The 100 ms floor keeps every loop far from a storm; tests use 100 to 150 ms.
  BACKUP_INTERVAL_MS: Object.freeze({ fallback: 60 * 60 * 1000, min: 100, max: MAX_TIMER_MS }),
  VET_RECOVERY_INTERVAL_MS: Object.freeze({ fallback: 60 * 1000, min: 100, max: MAX_TIMER_MS }),
  VET_DRAIN_MS: Object.freeze({ fallback: 10 * 1000, min: 100, max: 10 * 60 * 1000 }),
  SHUTDOWN_TIMEOUT_MS: Object.freeze({ fallback: 10 * 1000, min: 100, max: 10 * 60 * 1000 }),
  APPROVAL_TIMEOUT_MS: Object.freeze({ fallback: 5 * 60 * 1000, min: 1000, max: 24 * 60 * 60 * 1000 }),
  // Retention and change-log rotation (#80 settings keep their own message, see lib/backups.js).
  BACKUP_MAX_CHANGES: Object.freeze({ fallback: 5000, min: 1, max: 1000000 }),
  BACKUP_RETENTION_DAYS: Object.freeze({ fallback: 30, min: 1, max: 3650 }),
  BACKUP_MAX_SAFETY_SNAPSHOTS: Object.freeze({ fallback: 20, min: 1, max: 10000 }),
  BACKUP_MAX_SNAPSHOTS: Object.freeze({ fallback: 1000, min: 1, max: 100000 }),
});

// Reads one of ENV_LIMITS through positiveIntEnv.
export function intSetting(env, name) {
  const { fallback, min, max } = ENV_LIMITS[name];
  return positiveIntEnv(env, name, fallback, { min, max });
}
