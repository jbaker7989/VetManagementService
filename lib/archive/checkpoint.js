// #18 dedicated archive checkpoint journal (NOT the clinic authority volume). It records the last source
// sequence the target durably acknowledged, per-class chain heads and failure/quarantine state. It is replaced
// atomically (tmp + fsync + rename + directory fsync) and guarded by an exclusive lock so one archiver runs per
// clinic. Losing it is safe: the next run replays deterministically and acknowledges identical objects.
import os from "node:os";
import path from "node:path";
import { open, readFile, rename, rm, mkdir } from "node:fs/promises";
import { archiveError } from "./errors.js";
import { GENESIS } from "./batch.js";

export const CHECKPOINT_FORMAT = "vetscribe.audit-archive.checkpoint";
const RECENT_LIMIT = 200;
const QUARANTINE_LIMIT = 50;

export const checkpointPath = (dir, clinicId) => path.join(dir, `${clinicId}.checkpoint.json`);
const lockPath = (dir, clinicId) => path.join(dir, `${clinicId}.lock`);

export function initialState(clinicId) {
  return {
    format: CHECKPOINT_FORMAT, formatVersion: 1, clinicId, lastSequence: 0, eventCount: 0, classes: {}, recent: [], quarantine: [],
    failures: { consecutive: 0, lastCode: null, lastAt: null }, lastSuccessAt: null,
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
  return state;
}

async function writeAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  const handle = await open(tmp, "w", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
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
      let holder = null;
      try { holder = JSON.parse(await readFile(file, "utf8")); } catch { holder = null; }
      // Only a lock from a dead process on THIS host is reclaimed; anything else stays locked.
      if (holder && holder.host === os.hostname() && Number.isInteger(holder.pid) && !alive(holder.pid)) {
        await rm(file, { force: true });
        continue;
      }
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
  };
}

export function recordFailure(state, { code, at, quarantine }) {
  return {
    ...state,
    failures: { consecutive: state.failures.consecutive + 1, lastCode: code, lastAt: at },
    quarantine: quarantine ? [...state.quarantine, quarantine].slice(-QUARANTINE_LIMIT) : state.quarantine,
  };
}
