import { auditTrackerSettings, createAudit } from "../../lib/audit.js";

export function createMcpAudit(env) {
  const settings = auditTrackerSettings(env);
  const audit = createAudit({ ...settings, sink: (entry) => console.error(JSON.stringify(entry)) });
  return { audit, windowMs: settings.windowMs };
}

export function startIdleSweep(audit, windowMs) {
  // One bounded tracker batch per window. An idle audit timer must not keep stdio alive.
  const timer = setInterval(() => audit.sweepTracker(), windowMs);
  timer.unref();
  return () => clearInterval(timer);
}
