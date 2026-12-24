// #18 archive delivery: reads COMMITTED events from the clinic authority (read-only public store API), plans
// bounded class-homogeneous batches, persists each batch's exact intent and bytes BEFORE sending it
// append-if-absent with a PutObject-only identity, and advances the dedicated checkpoint ONLY after the target
// durably acknowledges it. A restart resends the persisted intent verbatim (new source events never change
// it); an existing key or uncertain outcome waits for operator reconciliation (lib/archive/reconcile.js). Retries are finite with capped exponential backoff; failures,
// conflicts, unclassified actions, clinic mismatches and backlog age produce operator alerts. The source
// authority is never written, so an archive outage cannot block or alter clinical work.
import { assertActivatable } from "./policy.js";
import { planBatches, buildManifest, batchKey, MANIFEST_FORMAT } from "./batch.js";
import {
  openCheckpoint, readCheckpoint, initialState, classHead, acknowledge, recordFailure, prepareIntent, markReconcileRequired,
  writePendingBody, readPendingBody, removePendingBody,
} from "./checkpoint.js";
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

// The audit-event lane: committed audit events from the clinic authority's public store API.
export function auditLane({ store, policy, clinicId }) {
  return {
    format: MANIFEST_FORMAT,
    listPage: (afterSequence, limit) => store.listAuditEvents({ afterSequence, limit }),
    plan: (page) => planBatches(page, { policy, clinicId }),
    // The exact records of a persisted intent, or null when the source no longer yields exactly one such batch.
    async rebuild(intent) {
      const events = await store.listAuditEvents({ afterSequence: intent.firstSequence - 1, limit: intent.eventCount });
      const plan = planBatches(events, { policy: { ...policy, batching: { maxEvents: intent.eventCount, maxBytes: Number.MAX_SAFE_INTEGER } }, clinicId });
      const [batch] = plan.batches;
      if (plan.batches.length !== 1 || batch.archiveClass !== intent.archiveClass || batch.records.length !== intent.eventCount) return null;
      return batch.records;
    },
    backlog: (state, at) => measureBacklog(store, state, at),
  };
}

export async function runArchiveCycle(options) {
  return runLane({ ...options, lane: auditLane(options) });
}

// One bounded delivery cycle over one source lane (audit events, or one #53 retained table: lib/archive/retained.js)
// with its own checkpoint journal. lane: { format, listPage(afterSequence, limit), plan(page) -> { batches, halted }
// (may throw ARCHIVE_SOURCE_GAP), rebuild(intent) -> records|null, backlog(state, at) -> backlog|null }.
export async function runLane({
  store, policy, clinicId, writer, checkpointDir, signer, alerts, nodeEnv = process.env.NODE_ENV, hooks = {}, sleep = defaultSleep, now = () => Date.now(), lane,
}) {
  const emit = (code, details) => alerts.emit(buildAlert(code, clinicId, details, now()));
  const summary = (status, extra = {}) => ({ status, archivedBatches: 0, archivedEvents: 0, resentIntents: 0, lastSequence: 0, attempts: 0, ...extra });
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
  const counters = { archivedBatches: 0, archivedEvents: 0, resentIntents: 0, attempts: 0 };
  let outcome = { status: "ok" };
  const stamp = () => new Date(now()).toISOString();

  // Sends the exact persisted intent bytes. Returns true when acknowledged; otherwise sets `outcome`.
  async function send(intent, body, { resend = false } = {}) {
    await hooks.beforeSend?.({ key: intent.key });
    for (let attempt = 1; ; attempt += 1) {
      counters.attempts = attempt;
      let ack;
      try {
        ack = await writer.appendIfAbsent({ archiveClass: intent.archiveClass, key: intent.key, body, sha256: intent.sha256 });
      } catch (error) {
        const code = error.code ?? "ARCHIVE_UNAVAILABLE";
        if (code === "ARCHIVE_EXISTS") {
          // The writer cannot (and must not) read the existing object: wait for operator reconciliation.
          state = markReconcileRequired(state, { at: stamp() });
          await checkpoint.commit(state);
          await emit("archive_reconcile_required", { code, firstSequence: intent.firstSequence, lastSequence: intent.lastSequence, archiveClass: intent.archiveClass });
          outcome = { status: "reconcile_required", code };
          return false;
        }
        if (attempt >= policy.delivery.maxAttempts || code === "ARCHIVE_DENIED" || code === "ARCHIVE_CONFLICT") {
          // The intent stays persisted ("prepared"): the next run resends the SAME bytes to the SAME key.
          state = recordFailure(state, { code, at: stamp() });
          await checkpoint.commit(state);
          await emit("archive_append_failed", { code, attempts: attempt, firstSequence: intent.firstSequence, consecutiveFailures: state.failures.consecutive });
          outcome = { status: "failed", code };
          return false;
        }
        await sleep(computeBackoff(attempt, policy.delivery.baseDelayMs));
        continue;
      }
      // The target durably acknowledged the immutable version. A crash here leaves the intent persisted.
      await hooks.afterAck?.({ key: intent.key, ack });
      state = acknowledge(state, { ...intent, versionId: ack.versionId, status: ack.status, at: stamp() });
      await checkpoint.commit(state);
      await removePendingBody(checkpointDir, clinicId);
      counters.archivedBatches += 1;
      counters.archivedEvents += intent.eventCount;
      if (resend) counters.resentIntents += 1;
      return true;
    }
  }

  // Recreates the exact pending bytes if the sidecar is missing: same events, index, previous hash and signer.
  async function pendingBytes(intent) {
    const saved = await readPendingBody(checkpointDir, clinicId, intent.sha256);
    if (saved) return saved;
    const records = await lane.rebuild(intent);
    if (!records) return null;
    const built = buildManifest({ clinicId, archiveClass: intent.archiveClass, policyVersion: policy.policyVersion, batchIndex: intent.batchIndex,
      previousBatchHash: intent.previousBatchHash, records, signer, format: lane.format });
    return built.sha256 === intent.sha256 ? built.body : null;
  }

  try {
    if (state.pending) {
      if (state.pending.state === "reconcile_required") {
        outcome = state.failures.lastCode === "ARCHIVE_CONFLICT" ? { status: "quarantined", code: "ARCHIVE_CONFLICT" } : { status: "reconcile_required", code: "ARCHIVE_EXISTS" };
        await emit(outcome.status === "quarantined" ? "archive_integrity_conflict" : "archive_reconcile_required", { code: outcome.code, firstSequence: state.pending.firstSequence });
      } else {
        const body = await pendingBytes(state.pending);
        if (!body) {
          outcome = { status: "halted", code: "ARCHIVE_CHECKPOINT_INVALID", sequence: state.pending.firstSequence };
        } else {
          await send(state.pending, body, { resend: true });
        }
      }
    }
    outer: while (outcome.status === "ok" && counters.archivedBatches < policy.delivery.maxBatchesPerRun) {
      const page = await lane.listPage(state.lastSequence, PAGE_SIZE);
      if (!page.length) break;
      let plan;
      try {
        if (page[0].sequence !== state.lastSequence + 1) throw Object.assign(new Error(), { code: "ARCHIVE_SOURCE_GAP" });
        plan = lane.plan(page);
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
          previousBatchHash: head.lastBatchHash, records: batch.records, signer, format: lane.format,
        });
        const intent = {
          archiveClass: batch.archiveClass, batchIndex: head.nextBatchIndex, previousBatchHash: head.lastBatchHash, batchHash: built.batchHash, sha256: built.sha256,
          key: batchKey({ prefix: policy.target.prefix, clinicId, archiveClass: batch.archiveClass, batchIndex: head.nextBatchIndex, firstSequence: built.firstSequence, lastSequence: built.lastSequence }),
          firstSequence: built.firstSequence, lastSequence: built.lastSequence, eventCount: batch.records.length, at: stamp(),
        };
        // Intent and exact bytes are durable BEFORE anything reaches the target.
        await writePendingBody(checkpointDir, clinicId, built.body);
        state = prepareIntent(state, intent);
        await checkpoint.commit(state);
        if (!(await send(state.pending, built.body))) break outer;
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

  const backlog = await Promise.resolve().then(() => lane.backlog(state, now())).catch(() => null);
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
      pendingIntent: state.pending ? { state: state.pending.state, firstSequence: state.pending.firstSequence, lastSequence: state.pending.lastSequence } : null,
    };
    if (!backlog) return { status: "source_unavailable", ...base, sourceLastSequence: null, pendingEvents: null, oldestPendingAgeMs: null };
    let status = "ok";
    if (state.failures.lastCode === "ARCHIVE_CONFLICT") status = "quarantined";
    else if (state.pending?.state === "reconcile_required") status = "reconcile_required";
    else if (state.failures.consecutive > 0 || (backlog.pendingEvents > 0 && backlog.oldestPendingAgeMs >= alertAfterMs)) status = "lagging";
    return { status, ...base, ...backlog };
  } finally {
    if (closeStore) await store.close();
  }
}
