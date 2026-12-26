// #178 HA-02 skew reporting. Leases, expiries and job claims are decided on the database clock on PostgreSQL (K2,
// t.now()), so a skewed app host cannot break them; skew is still worth knowing (logs, timestamps, cookies). The server
// samples dbNow − Date.now() on start and on the recovery interval; GET /health reports { source, skewMs }, and a skew
// above VET_CLOCK_SKEW_WARN_MS logs one warning at most every 10 minutes. Skew never fails readiness.
import { positiveIntEnv } from "./envConfig.js";

export const CLOCK_WARN_INTERVAL_MS = 10 * 60 * 1000;
export const DEFAULT_CLOCK_SKEW_WARN_MS = 2000;

export function clockSkewWarnMs(env = process.env) {
  return positiveIntEnv(env, "VET_CLOCK_SKEW_WARN_MS", DEFAULT_CLOCK_SKEW_WARN_MS, { min: 0, max: 86_400_000 });
}

export function createClockMonitor({ authority, env = process.env, log = () => {}, hostNow = () => Date.now() } = {}) {
  const warnMs = clockSkewWarnMs(env);
  const database = authority?.clockSource === "database" && typeof authority.read === "function";
  let skewMs = database ? null : 0;
  let warnedAt = -Infinity;
  return {
    status: () => ({ source: database ? "database" : "host", skewMs }),
    // One read transaction; the host time is the midpoint of the round trip. Failures leave the last value.
    async sample() {
      if (!database) return;
      try {
        const before = hostNow();
        const dbNow = await authority.read(async (t) => await t.now());
        const after = hostNow();
        skewMs = Math.round(dbNow - (before + after) / 2);
        if (Math.abs(skewMs) > warnMs && after - warnedAt >= CLOCK_WARN_INTERVAL_MS) {
          warnedAt = after;
          log(`clock skew between this host and the database is ${skewMs} ms (over VET_CLOCK_SKEW_WARN_MS=${warnMs}); leases and expiries use the database clock`);
        }
      } catch { /* informational only: readiness reports the database itself */ }
    },
  };
}
