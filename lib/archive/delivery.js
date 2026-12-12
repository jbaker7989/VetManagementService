// #18 archive delivery: reads COMMITTED events from the clinic authority (read-only public store API), plans
// bounded class-homogeneous batches, appends each one append-if-absent and advances the dedicated checkpoint
// ONLY after the target durably acknowledges it. Retries are finite with capped exponential backoff; failures,
// conflicts, unclassified actions, clinic mismatches and backlog age produce operator alerts. The source
// authority is never written, so an archive outage cannot block or alter clinical work.
import { assertActivatable } from "./policy.js";
import { planBatches, buildManifest, batchKey } from "./batch.js";
import { openCheckpoint, readCheckpoint, initialState, classHead, acknowledge, recordFailure } from "./checkpoint.js";
import { buildAlert } from "./alerts.js";
import { assertRoleTransport } from "./port.js";

const MAX_BACKOFF_MS = 30000;
const PAGE_SIZE = 1000;

export function computeBackoff(attempt, baseDelayMs) {
  if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError("attempt must be >= 1");
  return Math.min(MAX_BACKOFF_MS, baseDelayMs * 2 ** Math.min(attempt - 1, 20));
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HALT_ALERT = { ARCHIVE_UNCLASSIFIED: "archive_unclassified", ARCHIVE_CLINIC_MISMATCH: "archive_clinic_mismatch", ARCHIVE_EVENT_INVALID: "archive_integrity_conflict", ARCHIVE_SOURCE_GAP: "archive_source_gap" };

export async function runArchiveCycle({
  store, policy, clinicId, writer, checkpointDir, signer, alerts, nodeEnv = process.env.NODE_ENV, hooks = {}, sleep = defaultSleep, now = () => Date.now(),
}) {
  const emit = (code, details) => alerts.emit(buildAlert(code, clinicId, details, now()));
  const summary = (status, extra = {}) => ({ status, archivedBatches: 0, archivedEvents: 0, replayedBatches: 0, lastSequence: 0, attempts: 0, ...extra });
  try {
    assertActivatable(policy, { nodeEnv });
  } catch (error) {
    await emit("archive_policy_refused", { code: error.code });
    return summary("refused", { code: error.code, message: error.message });
  }
  assertRoleTransport(writer, "writer");

  let bound;
  try {
    const binding = await store.getClinicBinding();
    bound = binding.authorityClinicId ?? binding.markerClinicId;
  } catch {
    await emit("archive_append_failed", { code: "ARCHIVE_SOURCE_UNAVAILABLE" });
    return summary("failed", { code: "ARCHIVE_SOURCE_UNAVAILABLE", message: "Audit source unavailable" });
  }
  if (bound !== clinicId) {
    await emit("archive_clinic_mismatch", { code: "ARCHIVE_CLINIC_MISMATCH" });
    return summary("refused", { code: "ARCHIVE_CLINIC_MISMATCH", message: "Archive clinic binding does not match" });
  }

  let checkpoint;
  try {
    checkpoint = await openCheckpoint(checkpointDir, { clinicId });
  } catch (error) {
    await emit("archive_append_failed", { code: error.code ?? "ARCHIVE_CHECKPOINT_INVALID" });
    return summary("failed", { code: error.code ?? "ARCHIVE_CHECKPOINT_INVALID", message: error.message });
  }

  let state = checkpoint.state;
  const counters = { archivedBatches: 0, archivedEvents: 0, replayedBatches: 0, attempts: 0 };
  let outcome = { status: "ok" };
  try {
    outer: while (counters.archivedBatches < policy.delivery.maxBatchesPerRun) {
      const page = await store.listAuditEvents({ afterSequence: state.lastSequence, limit: PAGE_SIZE });
      if (!page.length) break;
      let plan;
      try {
        if (page[0].sequence !== state.lastSequence + 1) throw Object.assign(new Error(), { code: "ARCHIVE_SOURCE_GAP" });
        plan = planBatches(page, { policy, clinicId });
      } catch (error) {
        if (error.code !== "ARCHIVE_SOURCE_GAP") throw error;
        outcome = { status: "halted", code: "ARCHIVE_SOURCE_GAP", sequence: state.lastSequence + 1 };
        break;
      }
      for (const batch of plan.batches) {
        if (counters.archivedBatches >= policy.delivery.maxBatchesPerRun) break outer;
        const head = classHead(state, batch.archiveClass);
        const built = buildManifest({
          clinicId, archiveClass: batch.archiveClass, policyVersion: policy.policyVersion, batchIndex: head.nextBatchIndex,
          previousBatchHash: head.lastBatchHash, records: batch.records, signer,
        });
        const key = batchKey({ prefix: policy.target.prefix, clinicId, archiveClass: batch.archiveClass, batchIndex: head.nextBatchIndex, firstSequence: built.firstSequence, lastSequence: built.lastSequence });
        let ack;
        for (let attempt = 1; ; attempt += 1) {
          counters.attempts = attempt;
          try {
            ack = await writer.appendIfAbsent({ archiveClass: batch.archiveClass, key, body: built.body, sha256: built.sha256 });
            break;
          } catch (error) {
            const code = error.code ?? "ARCHIVE_UNAVAILABLE";
            if (code === "ARCHIVE_CONFLICT") {
              state = recordFailure(state, { code, at: new Date(now()).toISOString(), quarantine: { archiveClass: batch.archiveClass, key, batchHash: built.batchHash, firstSequence: built.firstSequence, lastSequence: built.lastSequence } });
              await checkpoint.commit(state);
              await emit("archive_integrity_conflict", { code, firstSequence: built.firstSequence, lastSequence: built.lastSequence, archiveClass: batch.archiveClass });
              outcome = { status: "quarantined", code };
              break outer;
            }
            if (attempt >= policy.delivery.maxAttempts || code === "ARCHIVE_DENIED") {
              state = recordFailure(state, { code, at: new Date(now()).toISOString() });
              await checkpoint.commit(state);
              await emit("archive_append_failed", { code, attempts: attempt, firstSequence: built.firstSequence, consecutiveFailures: state.failures.consecutive });
              outcome = { status: "failed", code };
              break outer;
            }
            await sleep(computeBackoff(attempt, policy.delivery.baseDelayMs));
          }
        }
        // The target has durably acknowledged the immutable version. A crash here is safe: replay is byte-identical.
        await hooks.afterAck?.({ key, ack });
        state = acknowledge(state, {
          archiveClass: batch.archiveClass, key, versionId: ack.versionId, batchHash: built.batchHash, firstSequence: built.firstSequence,
          lastSequence: built.lastSequence, eventCount: batch.records.length, status: ack.status, at: new Date(now()).toISOString(),
        });
        await checkpoint.commit(state);
        counters.archivedBatches += 1;
        counters.archivedEvents += batch.records.length;
        if (ack.status === "exists-identical") counters.replayedBatches += 1;
      }
      if (plan.halted) {
        outcome = { status: "halted", code: plan.halted.code, sequence: plan.halted.sequence };
        break;
      }
    }
  } catch (error) {
    outcome = { status: "failed", code: error.code === "ARCHIVE_SOURCE_GAP" ? error.code : "ARCHIVE_SOURCE_UNAVAILABLE" };
    await emit("archive_append_failed", { code: outcome.code });
  } finally {
    await checkpoint.release();
  }
  if (outcome.status === "halted") await emit(HALT_ALERT[outcome.code] ?? "archive_append_failed", { code: outcome.code, sequence: outcome.sequence ?? null });

  const backlog = await measureBacklog(store, state, now()).catch(() => null);
  if (backlog && backlog.pendingEvents > 0 && backlog.oldestPendingAgeMs >= policy.delivery.alertAfterMs) {
    await emit("archive_backlog", { pendingEvents: backlog.pendingEvents, oldestPendingAgeMs: backlog.oldestPendingAgeMs, lastAcknowledgedSequence: state.lastSequence });
  }
  return {
    ...outcome, ...counters, lastSequence: state.lastSequence, backlog,
    ...(outcome.code ? { message: `Archive ${outcome.status}` } : {}),
  };
}

async function measureBacklog(store, state, at) {
  const health = await store.getAuditHealth();
  if (health.status !== "ok") return null;
  const pendingEvents = Math.max(0, health.lastSequence - state.lastSequence);
  let oldestPendingAgeMs = null;
  if (pendingEvents) {
    const [next] = await store.listAuditEvents({ afterSequence: state.lastSequence, limit: 1 });
    const committed = Date.parse(next?.timestamp);
    oldestPendingAgeMs = Number.isFinite(committed) ? Math.max(0, at - committed) : null;
  }
  return { sourceLastSequence: health.lastSequence, pendingEvents, oldestPendingAgeMs };
}

// Read-only health: never takes the archiver lock, never touches the target.
export async function archiveHealth({ store, checkpointDir, clinicId, now = Date.now(), alertAfterMs = Infinity, closeStore = false }) {
  try {
    const state = (await readCheckpoint(checkpointDir, clinicId)) ?? initialState(clinicId);
    const backlog = await measureBacklog(store, state, now);
    const base = {
      clinicId, lastAcknowledgedSequence: state.lastSequence, acknowledgedEventCount: state.eventCount, consecutiveFailures: state.failures.consecutive,
      lastFailureCode: state.failures.lastCode, quarantined: state.quarantine.length, lastSuccessAt: state.lastSuccessAt,
    };
    if (!backlog) return { status: "source_unavailable", ...base, sourceLastSequence: null, pendingEvents: null, oldestPendingAgeMs: null };
    let status = "ok";
    if (state.failures.lastCode === "ARCHIVE_CONFLICT") status = "quarantined";
    else if (state.failures.consecutive > 0 || (backlog.pendingEvents > 0 && backlog.oldestPendingAgeMs >= alertAfterMs)) status = "lagging";
    return { status, ...base, ...backlog };
  } finally {
    if (closeStore) await store.close();
  }
}
