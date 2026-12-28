// #18 operator reconciliation. The runtime writer is PutObject-only and cannot read the archive, so when a
// conditional create finds an existing key (412), when an outcome was uncertain (timeout or crash after ACK),
// or when the checkpoint was lost, the writer stops and waits. This path runs with the SEPARATE read-only
// operator identity: it verifies the whole archive (exact original versions, signatures, hashes, chains,
// coverage), compares every archived event beyond the checkpoint with the source authority, and compares the
// pending intent with the exact object at its key. Only then may the checkpoint advance (or the intent be
// re-sent). Anything else is quarantined and alerted; nothing is ever overwritten or trusted by existence.
import { assertActivatable } from "./policy.js";
import { canonicalJson, projectEvent, sha256 } from "./canonical.js";
import { buildAlert } from "./alerts.js";
import { verifyArchive } from "./verify.js";
import { openCheckpoint, recordFailure, addReceipt, removePendingBody } from "./checkpoint.js";

const PAGE_SIZE = 1000;

// Pure decision. report: { ok, lastSequence, eventCount, batches:[{key,archiveClass,batchIndex,batchHash,sha256,...}], events:[{sequence,eventHash}] }
// sourceHash(sequence) -> projected source event hash or null.
export function planReconcile({ state, report, sourceHash }) {
  const quarantine = (code) => ({ decision: "quarantine", code });
  if (!report.ok) return quarantine("archive_verify_failed");
  const archivedThrough = report.lastSequence ?? 0;
  if (archivedThrough < state.lastSequence) return quarantine("archive_behind_checkpoint");
  for (const event of report.events) {
    if (event.sequence > state.lastSequence && sourceHash(event.sequence) !== event.eventHash) return quarantine("source_mismatch");
  }
  let pending = state.pending ?? null;
  if (pending) {
    const object = report.batches.find((batch) => batch.key === pending.key);
    if (object) {
      if (object.sha256 !== pending.sha256 || object.batchHash !== pending.batchHash) return quarantine("pending_object_mismatch");
      pending = null;
    } else if (archivedThrough >= pending.firstSequence) {
      return quarantine("pending_range_conflict");
    } else {
      pending = { ...pending, state: "prepared" };
    }
  }
  const reset = { consecutive: 0, lastCode: null, lastAt: null };
  if (archivedThrough === state.lastSequence) {
    if (!state.pending) return { decision: "unchanged", state };
    return { decision: "retry", state: { ...state, pending, failures: reset } };
  }
  const heads = {};
  for (const batch of report.batches) {
    if (!heads[batch.archiveClass] || heads[batch.archiveClass].nextBatchIndex <= batch.batchIndex) {
      heads[batch.archiveClass] = { nextBatchIndex: batch.batchIndex + 1, lastBatchHash: batch.batchHash };
    }
  }
  return {
    decision: "advance",
    state: { ...state, lastSequence: archivedThrough, eventCount: report.eventCount, classes: { ...state.classes, ...heads }, pending, failures: reset },
  };
}

// Applies the reconcile decision to one open checkpoint (the audit journal, or a #53 retained class's journal).
// report: { ok, lastSequence, eventCount, batches, events, problems }.
export async function commitReconcile({ checkpoint, checkpointDir, clinicId, report, sourceHash, emit, now }) {
  const state = checkpoint.state;
  const plan = planReconcile({ state, report: { ...report, events: report.events ?? [] }, sourceHash });
  const at = new Date(now()).toISOString();
  if (plan.decision === "quarantine") {
    const next = recordFailure(state, { code: "ARCHIVE_CONFLICT", at, quarantine: { code: plan.code, key: state.pending?.key ?? null, at } });
    await checkpoint.commit(next);
    await emit("archive_integrity_conflict", { code: plan.code, problemCount: report.problems.length, lastAcknowledgedSequence: state.lastSequence });
    return { status: "quarantined", code: plan.code, lastSequence: state.lastSequence, problems: report.problems.map(({ code, archiveClass }) => ({ code, archiveClass })) };
  }
  if (plan.decision === "unchanged") return { status: "unchanged", lastSequence: state.lastSequence };
  const next = addReceipt(plan.state, {
    method: "operator_reconcile", decision: plan.decision, at, archivedThrough: report.lastSequence ?? 0, verifiedBatches: report.batches.length,
    previousSequence: state.lastSequence, pendingKey: state.pending?.key ?? null, pendingSha256: state.pending?.sha256 ?? null,
  });
  await checkpoint.commit(next);
  if (state.pending && !next.pending) await removePendingBody(checkpointDir, clinicId);
  return { status: plan.decision === "advance" ? "reconciled" : "retry", lastSequence: next.lastSequence, advancedEvents: next.lastSequence - state.lastSequence };
}

export async function reconcileArchive({
  operator, store, closeStore = false, policy, publicKeyPem, keyring, clinicId, checkpointDir, alerts, nodeEnv = process.env.NODE_ENV, now = () => Date.now(),
}) {
  const emit = (code, details) => alerts.emit(buildAlert(code, clinicId, details, now()));
  try {
    try {
      assertActivatable(policy, { nodeEnv });
    } catch (error) {
      await emit("archive_policy_refused", { code: error.code });
      return { status: "refused", code: error.code };
    }
    const binding = await store.getClinicBinding();
    if ((binding.authorityClinicId ?? binding.markerClinicId) !== clinicId) {
      await emit("archive_clinic_mismatch", { code: "ARCHIVE_CLINIC_MISMATCH" });
      return { status: "refused", code: "ARCHIVE_CLINIC_MISMATCH" };
    }
    const checkpoint = await openCheckpoint(checkpointDir, { clinicId });
    try {
      const state = checkpoint.state;
      const report = await verifyArchive({ operator, policy, publicKeyPem, keyring, clinicId, includeManifests: true });
      const hashes = new Map();
      if (report.ok && (report.lastSequence ?? 0) > state.lastSequence) {
        let after = state.lastSequence;
        while (after < report.lastSequence) {
          const page = await store.listAuditEvents({ afterSequence: after, limit: Math.min(PAGE_SIZE, report.lastSequence - after) });
          if (!page.length) break;
          for (const event of page) {
            try { hashes.set(event.sequence, sha256(canonicalJson(projectEvent(event, { clinicId })))); } catch { hashes.set(event.sequence, null); }
          }
          after = page.at(-1).sequence;
        }
      }
      return await commitReconcile({ checkpoint, checkpointDir, clinicId, report, sourceHash: (sequence) => hashes.get(sequence) ?? null, emit, now });
    } finally {
      await checkpoint.release();
    }
  } finally {
    if (closeStore) await store.close();
  }
}
