// #53 MA-11 five-year retention: archive delivery, health and operator reconcile for the retained tables
// (lib/storage/retainedTables.js, contract K5). Each retained table is its own lane with its own archiveClass and
// checkpoint journal (<checkpointDir>/retained/<archiveClass>/), delivered by the SAME runner as audit events
// (lib/archive/delivery.js runLane): bounded batches, persisted intent and exact bytes before send, append-if-absent
// writes, checkpoint advance only on acknowledgement, operator reconcile on conflicts.
//
// The source is the read-only reader from openRetainedSource; nothing here can write the clinic authority.
// A listed table that is absent or empty is skipped ("empty"). A table WITH rows whose policy has no five-year
// COMPLIANCE class is refused (POLICY_RETENTION_REQUIRED) and alerted, and nothing is sent for it.
import { RETAINED_TABLES, RETAINED_TIME_COLUMN } from "../storage/retainedTables.js";
import { canonicalJson, sha256 } from "./canonical.js";
import { assertActivatable } from "./policy.js";
import { buildAlert } from "./alerts.js";
import { runLane } from "./delivery.js";
import { openCheckpoint, readCheckpoint, initialState, checkpointScope } from "./checkpoint.js";
import { verifyArchive } from "./verify.js";
import { commitReconcile } from "./reconcile.js";
import {
  RETAINED_MANIFEST_FORMAT, planRetainedBatches, projectRetainedRow, retainedPolicyRefusal,
} from "./retainedRecords.js";

export {
  RETAINED_MANIFEST_FORMAT, RETAINED_RECORD_FIELDS, projectRetainedRow, planRetainedBatches, retainedRecordProblems, retainedPolicyRefusal,
} from "./retainedRecords.js";

const PAGE_SIZE = 1000;
// Worst status wins when several classes report.
const RANK = { lagging: 1, ok: 0, empty: 0, unchanged: 0, reconciled: 0, retry: 0, not_configured: 0, failed: 1, halted: 2, reconcile_required: 3, quarantined: 3, refused: 4 };

// #140: a directory or a database checkpoint location (lib/archive/checkpoint.js checkpointScope).
export const retainedCheckpointDir = (checkpointDir, archiveClass) => checkpointScope(checkpointDir, "retained", archiveClass);

function overall(classes) {
  let worst = { status: "ok", code: null };
  for (const result of Object.values(classes)) {
    if ((RANK[result.status] ?? 1) > (RANK[worst.status] ?? 0)) worst = { status: result.status, code: result.code ?? null };
  }
  return worst;
}

const withSequence = (rows) => rows.map((row) => ({ ...row, sequence: row.seq }));

export function retainedLane({ source, policy, clinicId, entry }) {
  const { table, archiveClass } = entry;
  const plan = (rows, batching = policy.batching) => planRetainedBatches(rows, { policy: { ...policy, batching }, clinicId, table, archiveClass });
  return {
    format: RETAINED_MANIFEST_FORMAT,
    listPage: async (afterSequence, limit) => withSequence(await source.listRows(table, { afterSeq: afterSequence, limit })),
    plan: (page) => plan(page),
    async rebuild(intent) {
      if (intent.archiveClass !== archiveClass) return null;
      const rows = await source.listRows(table, { afterSeq: intent.firstSequence - 1, limit: intent.eventCount });
      if (rows.length !== intent.eventCount) return null;
      const rebuilt = plan(rows, { maxEvents: intent.eventCount, maxBytes: Number.MAX_SAFE_INTEGER });
      return rebuilt.halted || rebuilt.batches.length !== 1 ? null : rebuilt.batches[0].records;
    },
    async backlog(state, at) {
      const info = (await source.tables()).find((t) => t.table === table);
      const pendingEvents = Math.max(0, info.lastSequence - state.lastSequence);
      let oldestPendingAgeMs = null;
      if (pendingEvents) {
        const [next] = await source.listRows(table, { afterSeq: state.lastSequence, limit: 1 });
        const committed = Date.parse(next?.[RETAINED_TIME_COLUMN[table]]);
        oldestPendingAgeMs = Number.isFinite(committed) ? Math.max(0, at - committed) : null;
      }
      return { sourceLastSequence: info.lastSequence, pendingEvents, oldestPendingAgeMs };
    },
  };
}

// One bounded cycle over every retained table. Returns { status, code, classes: { [archiveClass]: {...} } }.
export async function runRetainedArchiveCycle({
  store, source, policy, clinicId, writer, checkpointDir, signer, alerts, nodeEnv = process.env.NODE_ENV, hooks, sleep, now = () => Date.now(),
}) {
  const emit = (code, details) => alerts.emit(buildAlert(code, clinicId, details, now()));
  try {
    assertActivatable(policy, { nodeEnv });
  } catch (error) {
    await emit("archive_policy_refused", { code: error.code });
    return { status: "refused", code: error.code, classes: {} };
  }
  let tables;
  try {
    tables = await source.tables();
  } catch (error) {
    await emit("archive_append_failed", { code: "ARCHIVE_SOURCE_UNAVAILABLE" });
    return { status: "failed", code: error.code ?? "ARCHIVE_SOURCE_UNAVAILABLE", classes: {} };
  }
  const classes = {};
  for (const info of tables) {
    const base = { table: info.table, archivedBatches: 0, archivedEvents: 0, resentIntents: 0, lastSequence: 0, sourceLastSequence: info.lastSequence };
    if (!info.present || info.rowCount === 0) {
      classes[info.archiveClass] = { ...base, status: "empty", code: null };
      continue;
    }
    const refusal = retainedPolicyRefusal(policy, [info.table]);
    if (refusal) {
      await emit("archive_policy_refused", { code: refusal, archiveClass: info.archiveClass });
      classes[info.archiveClass] = { ...base, status: "refused", code: refusal };
      continue;
    }
    const result = await runLane({
      store, policy, clinicId, writer, checkpointDir: retainedCheckpointDir(checkpointDir, info.archiveClass), signer, alerts, nodeEnv,
      ...(hooks ? { hooks } : {}), ...(sleep ? { sleep } : {}), now, lane: retainedLane({ source, policy, clinicId, entry: info }),
    });
    classes[info.archiveClass] = {
      ...base, status: result.status, code: result.code ?? null, archivedBatches: result.archivedBatches, archivedEvents: result.archivedEvents,
      resentIntents: result.resentIntents, lastSequence: result.lastSequence, backlog: result.backlog ?? null,
    };
  }
  return { ...overall(classes), classes };
}

// Read-only health per retained class: never takes a lock, never touches the target. Each class gets a status
// with the same meaning as the audit health and the run exit mapping: "refused" (rows but no five-year policy
// class, POLICY_RETENTION_REQUIRED), "quarantined", "reconcile_required", "lagging" (failures, or pending rows older
// than alertAfterMs) or "ok". Returns { status, code, classes } with the worst class status.
export async function retainedHealth({ source, policy, checkpointDir, clinicId, alertAfterMs = Infinity, now = Date.now() }) {
  const tables = await source.tables();
  const classes = {};
  for (const info of tables) {
    const state = (await readCheckpoint(retainedCheckpointDir(checkpointDir, info.archiveClass), clinicId)) ?? initialState(clinicId);
    const pendingRows = Math.max(0, info.lastSequence - state.lastSequence);
    let oldestPendingAgeMs = null;
    if (pendingRows) {
      const [next] = await source.listRows(info.table, { afterSeq: state.lastSequence, limit: 1 });
      const committed = Date.parse(next?.[RETAINED_TIME_COLUMN[info.table]]);
      oldestPendingAgeMs = Number.isFinite(committed) ? Math.max(0, now - committed) : null;
    }
    const refusal = policy && info.rowCount > 0 ? retainedPolicyRefusal(policy, [info.table]) : null;
    let status = "ok";
    let code = null;
    if (refusal) { status = "refused"; code = refusal; }
    else if (state.failures.lastCode === "ARCHIVE_CONFLICT") { status = "quarantined"; code = "ARCHIVE_CONFLICT"; }
    else if (state.pending?.state === "reconcile_required") { status = "reconcile_required"; code = "ARCHIVE_EXISTS"; }
    else if (state.failures.consecutive > 0) { status = "lagging"; code = state.failures.lastCode ?? "ARCHIVE_BACKLOG"; }
    else if (pendingRows > 0 && oldestPendingAgeMs !== null && oldestPendingAgeMs >= alertAfterMs) { status = "lagging"; code = "ARCHIVE_BACKLOG"; }
    classes[info.archiveClass] = {
      status, code, table: info.table, present: info.present, sourceLastSequence: info.lastSequence, lastAcknowledgedSequence: state.lastSequence,
      pendingRows, oldestPendingAgeMs, consecutiveFailures: state.failures.consecutive, lastFailureCode: state.failures.lastCode,
      pendingIntent: state.pending ? { state: state.pending.state, firstSequence: state.pending.firstSequence, lastSequence: state.pending.lastSequence } : null,
    };
  }
  return { ...overall(classes), classes };
}

// Operator reconcile for every retained class the policy names (read-only operator identity): verifies the whole
// archive once, then per class compares archived rows beyond its checkpoint with the source and decides exactly as
// the audit reconcile does (advance, retry, unchanged or quarantine).
export async function reconcileRetained({
  operator, store, source, policy, publicKeyPem, keyring, clinicId, checkpointDir, alerts, nodeEnv = process.env.NODE_ENV, now = () => Date.now(),
}) {
  const emit = (code, details) => alerts.emit(buildAlert(code, clinicId, details, now()));
  try {
    assertActivatable(policy, { nodeEnv });
  } catch (error) {
    await emit("archive_policy_refused", { code: error.code });
    return { status: "refused", code: error.code, classes: {} };
  }
  const binding = await store.getClinicBinding();
  if ((binding.authorityClinicId ?? binding.markerClinicId) !== clinicId) {
    await emit("archive_clinic_mismatch", { code: "ARCHIVE_CLINIC_MISMATCH" });
    return { status: "refused", code: "ARCHIVE_CLINIC_MISMATCH", classes: {} };
  }
    const report = await verifyArchive({ operator, policy, publicKeyPem, keyring, clinicId, includeManifests: true });
  const classes = {};
  for (const entry of RETAINED_TABLES) {
    const lane = report.retained[entry.archiveClass];
    if (!lane) { classes[entry.archiveClass] = { status: "not_configured" }; continue; }
    const dir = retainedCheckpointDir(checkpointDir, entry.archiveClass);
    const checkpoint = await openCheckpoint(dir, { clinicId });
    try {
      const problems = report.problems.filter((problem) => problem.archiveClass === entry.archiveClass);
      const classReport = { ok: problems.length === 0, lastSequence: lane.lastSequence, eventCount: lane.rowCount, batches: lane.batches, events: lane.events ?? [], problems };
      const hashes = new Map();
      if (classReport.ok && (lane.lastSequence ?? 0) > checkpoint.state.lastSequence) {
        let after = checkpoint.state.lastSequence;
        while (after < lane.lastSequence) {
          const page = await source.listRows(entry.table, { afterSeq: after, limit: Math.min(PAGE_SIZE, lane.lastSequence - after) });
          if (!page.length) break;
          for (const row of page) {
            try { hashes.set(row.seq, sha256(canonicalJson(projectRetainedRow(entry.table, row, { clinicId })))); } catch { hashes.set(row.seq, null); }
          }
          after = page.at(-1).seq;
        }
      }
      classes[entry.archiveClass] = await commitReconcile({
        checkpoint, checkpointDir: dir, clinicId, report: classReport, sourceHash: (sequence) => hashes.get(sequence) ?? null, emit, now,
      });
    } finally {
      await checkpoint.release();
    }
  }
  return { ...overall(classes), classes };
}
