// MA-15/16: what the store and the job worker both need to know about jobs, drafts and switches.
import { fingerprint } from "../auditEvents.js";
import { StorageError } from "../storage/errors.js";

export const JOBS_TABLE = "agent_jobs";
export const RERUN_RECEIPTS_TABLE = "agent_rerun_receipts";
export const JOB_TTL_MS = 30 * 86_400_000;
export const RERUN_DUPLICATE_MS = 2_000;
export const RERUN_WRITER_BUDGET_MS = 60_000;
export const STALE_MS = 86_400_000;
export const switchKey = (agentId) => `agent_switch:${agentId}`;
export const sourceDigest = (record, fields) => fingerprint(Object.fromEntries(fields.map((key) => [key, record?.[key] ?? null])));
export const isAgentSession = (sessionId) => typeof sessionId === "string" && sessionId.startsWith("agent:");
export const draftSessionOf = ({ agentId, visitId }) => `agent:${agentId}:${visitId}`;
export const draftIdForRun = (runId) => `draft.${runId}`;

export function rerunReceiptScope({ clinicId, actorId, staffSessionId, visitId, agentId }) {
  if (!actorId || !staffSessionId) return null;
  return fingerprint({ clinicId, actorId, staffSessionId, visitId, agentId });
}

export function matchesRerunReceipt(requestedAt, acceptedAt) {
  return requestedAt < acceptedAt + RERUN_DUPLICATE_MS;
}

export function jobLeaseFenced() {
  return new StorageError("The agent job lease is no longer held", { code: "LEASE_FENCED", status: 409 });
}

// #341: the check belongs to the transaction that makes a publication side effect durable.
export function assertJobPublication(job, publication, at) {
  if (job?.status !== "running" || !publication.claim || !publication.runId ||
      job.claim !== publication.claim || !(job.leaseUntil > at) || job.runId !== publication.runId ||
      job.visitId !== publication.visitId || job.agentId !== publication.agentId || job.event !== publication.event) {
    throw jobLeaseFenced();
  }
}

export async function checkJobPublication(t, publication) {
  const at = await publication.now(t);
  const row = await t.getState(JOBS_TABLE, publication.id, { now: at });
  if (row?.owner !== "open") throw jobLeaseFenced();
  assertJobPublication(row.data, publication, at);
  return at;
}

// A staff Re-run makes queued or deferred work due on the current record. Attempts and provider admission still apply.
export function rerunPatch(job, at) {
  if (!["queued", "deferred"].includes(job.status)) return null;
  const { sourceDigest: _digest, ...rest } = job;
  return { ...rest, nextAt: Math.min(job.nextAt, at) };
}
