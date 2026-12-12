// #18 dedicated archive checkpoint journal (NOT the clinic authority volume). It records the last source
// sequence the target durably acknowledged, per-class chain heads and failure/quarantine state. It is replaced
// atomically (tmp + fsync + rename + directory fsync) and guarded by an exclusive lock so one archiver runs per
// clinic. Before any send it records the exact batch INTENT (key, class, index, previous hash, batch hash,
// sha256, sequence range) and keeps the exact bytes in a sidecar file, so a restart resends the same object
// regardless of new source events. An existing key or uncertain outcome is resolved only by the operator
// reconcile path (lib/archive/reconcile.js); a lost checkpoint is rebuilt there from the verified archive.
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { open, readFile, rename, rm, mkdir } from "node:fs/promises";
import crypto from "node:crypto";
import { archiveError } from "./errors.js";
import { GENESIS } from "./batch.js";

export const CHECKPOINT_FORMAT = "vetscribe.audit-archive.checkpoint";
const RECENT_LIMIT = 200;
const RECEIPT_LIMIT = 50;
const QUARANTINE_LIMIT = 50;

export const checkpointPath = (dir, clinicId) => path.join(dir, `${clinicId}.checkpoint.json`);
const lockPath = (dir, clinicId) => path.join(dir, `${clinicId}.lock`);
export const pendingBodyPath = (dir, clinicId) => path.join(dir, `${clinicId}.pending-batch.json`);

export function initialState(clinicId) {
  return {
    format: CHECKPOINT_FORMAT, formatVersion: 1, clinicId, lastSequence: 0, eventCount: 0, classes: {}, recent: [], quarantine: [],
    failures: { consecutive: 0, lastCode: null, lastAt: null }, lastSuccessAt: null, pending: null, receipts: [],
  };
}

export async function readCheckpoint(dir, clinicId) {
  let text;
  try {
    text = await readFile(checkpointPath(dir, clinicId), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
  }
  let state;
  try { state = JSON.parse(text); } catch (error) { throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error); }
  if (state?.format !== CHECKPOINT_FORMAT || state.clinicId !== clinicId || !Number.isSafeInteger(state.lastSequence) || state.lastSequence < 0 ||
    typeof state.classes !== "object" || state.classes === null) {
    throw archiveError("ARCHIVE_CHECKPOINT_INVALID");
  }
  return { pending: null, receipts: [], ...state };
}

// Exact bytes of the pending batch, written (fsynced) BEFORE the intent is committed and the send starts.
export async function writePendingBody(dir, clinicId, body) {
  await writeAtomicBytes(pendingBodyPath(dir, clinicId), body);
}

export async function readPendingBody(dir, clinicId, expectedSha256) {
  try {
    const bytes = await readFile(pendingBodyPath(dir, clinicId));
    return crypto.createHash("sha256").update(bytes).digest("hex") === expectedSha256 ? bytes : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
  }
}

export const removePendingBody = (dir, clinicId) => rm(pendingBodyPath(dir, clinicId), { force: true });

async function writeAtomic(file, value) {
  await writeAtomicBytes(file, Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8"));
}

async function writeAtomicBytes(file, bytes) {
  const tmp = `${file}.${process.pid}.tmp`;
  const handle = await open(tmp, "w", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, file);
  const dir = await open(path.dirname(file), "r");
  try { await dir.sync(); } catch { /* some filesystems refuse directory fsync */ } finally { await dir.close(); }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

const deadLocalHolder = (holder) => Boolean(holder) && holder.host === os.hostname() && Number.isInteger(holder.pid) && !alive(holder.pid);
const readHolder = async (file) => { try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; } };

// Reclaims a stale lock left by a dead archiver. Several processes can observe the same stale lock at once, so
// removal is serialized through an exclusive `.reclaim` file and the holder is RE-READ under it: a lock that a
// faster reclaimer already replaced (live holder) is never removed. A reclaim file left by a crash fails safe
// (ARCHIVE_LOCKED) until an operator removes it after confirming no archiver runs.
async function reclaimStaleLock(file) {
  const guard = `${file}.reclaim`;
  let handle;
  try {
    handle = await open(guard, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
  }
  try {
    await handle.close();
    if (!existsSync(file)) return true; // already reclaimed by another process: contend for a fresh lock
    if (!deadLocalHolder(await readHolder(file))) return false;
    await rm(file, { force: true });
    return true;
  } finally {
    await rm(guard, { force: true });
  }
}

async function acquireLock(file) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(file, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() }));
      await handle.sync();
      await handle.close();
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
      // Only a lock from a dead process on THIS host is reclaimed; anything else stays locked.
      if (deadLocalHolder(await readHolder(file)) && await reclaimStaleLock(file)) continue;
      throw archiveError("ARCHIVE_LOCKED");
    }
  }
  throw archiveError("ARCHIVE_LOCKED");
}

export async function openCheckpoint(dir, { clinicId }) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = lockPath(dir, clinicId);
  await acquireLock(lock);
  let state;
  try {
    state = (await readCheckpoint(dir, clinicId)) ?? initialState(clinicId);
  } catch (error) {
    await rm(lock, { force: true });
    throw error;
  }
  const file = checkpointPath(dir, clinicId);
  return {
    state,
    async commit(next) { await writeAtomic(file, next); },
    async release() { await rm(lock, { force: true }); },
  };
}

// Pure state transitions -------------------------------------------------------------------------------------

export function classHead(state, archiveClass) {
  return state.classes[archiveClass] ?? { nextBatchIndex: 0, lastBatchHash: GENESIS };
}

// Records the exact batch about to be sent. Only one intent may be outstanding.
export function prepareIntent(state, { archiveClass, key, batchIndex, previousBatchHash, batchHash, sha256, firstSequence, lastSequence, eventCount, at }) {
  if (state.pending) throw archiveError("ARCHIVE_CHECKPOINT_INVALID");
  if (firstSequence !== state.lastSequence + 1) throw archiveError("ARCHIVE_CHECKPOINT_INVALID");
  return { ...state, pending: { state: "prepared", archiveClass, key, batchIndex, previousBatchHash, batchHash, sha256, firstSequence, lastSequence, eventCount, preparedAt: at } };
}

// The target refused the conditional create (key exists) or the outcome is otherwise uncertain: wait for the operator.
export function markReconcileRequired(state, { at }) {
  return { ...recordFailure(state, { code: "ARCHIVE_EXISTS", at }), pending: { ...state.pending, state: "reconcile_required" } };
}

export function addReceipt(state, receipt) {
  return { ...state, receipts: [...(state.receipts ?? []), receipt].slice(-RECEIPT_LIMIT) };
}

export function acknowledge(state, { archiveClass, key, versionId, batchHash, firstSequence, lastSequence, eventCount, status, at }) {
  const head = classHead(state, archiveClass);
  return {
    ...state,
    lastSequence,
    eventCount: state.eventCount + eventCount,
    classes: { ...state.classes, [archiveClass]: { nextBatchIndex: head.nextBatchIndex + 1, lastBatchHash: batchHash } },
    recent: [...state.recent, { archiveClass, key, versionId, batchHash, firstSequence, lastSequence, status, at }].slice(-RECENT_LIMIT),
    failures: { consecutive: 0, lastCode: null, lastAt: null },
    lastSuccessAt: at,
    pending: null,
  };
}

export function recordFailure(state, { code, at, quarantine }) {
  return {
    ...state,
    failures: { consecutive: state.failures.consecutive + 1, lastCode: code, lastAt: at },
    quarantine: quarantine ? [...state.quarantine, quarantine].slice(-QUARANTINE_LIMIT) : state.quarantine,
  };
}
