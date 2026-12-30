// MA-15/16: what the store and the job worker both need to know about jobs, drafts and switches.
import { fingerprint } from "../auditEvents.js";

export const JOBS_TABLE = "agent_jobs";
export const JOB_TTL_MS = 30 * 86_400_000;
export const STALE_MS = 86_400_000;
export const switchKey = (agentId) => `agent_switch:${agentId}`;
export const sourceDigest = (record, fields) => fingerprint(Object.fromEntries(fields.map((key) => [key, record?.[key] ?? null])));
export const isAgentSession = (sessionId) => typeof sessionId === "string" && sessionId.startsWith("agent:");

// A staff Re-run makes queued or deferred work due on the current record. Attempts and provider admission still apply.
export function rerunPatch(job, at) {
  if (!["queued", "deferred"].includes(job.status)) return null;
  const { sourceDigest: _digest, ...rest } = job;
  return { ...rest, nextAt: Math.min(job.nextAt, at) };
}
