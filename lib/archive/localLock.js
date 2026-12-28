// #266 the exclusive per-clinic DIRECTORY checkpoint lock (lib/archive/checkpoint.js; the database location uses
// authority.acquireLock instead and never reaches this module). Internal to lib/archive.
//
// Ownership: every acquisition writes `{pid, host, at, token}` with a fresh random token and returns that owner. Only
// the matching owner can remove its lock, so a stale or repeated release can never delete a later owner's lock.
// Serialization: EVERY removal of the lock -- owner release, creation write-failure cleanup and stale reclaim -- runs
// inside the same exclusive `<lock>.reclaim` guard and re-reads the lock first, so no remover can act between another
// remover's check and its unlink. Creation itself is `open(..., "wx")`: it succeeds only when no lock exists, so it
// cannot evict anyone. Fail-safe: anything unrecognised (malformed, remote, live, changed, unreadable) is never removed,
// and a guard left by a crash keeps the lock in place until an operator removes it after confirming no archiver runs.
import os from "node:os";
import crypto from "node:crypto";
import { open, readFile, rm } from "node:fs/promises";
import { archiveError } from "./errors.js";

export const GUARD_WAIT_MS = 1000;
const UNREADABLE = Symbol("unreadable");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The exact bytes of a lock record; the legacy fields stay first so older readers see the same shape plus `token`.
export const lockRecord = ({ pid, host, at, token }) => JSON.stringify({ pid, host, at, token });

export function holderOf(text) {
  if (typeof text !== "string") return null;
  try { return JSON.parse(text); } catch { return null; }
}

// #267 a process id names one process only when it is a positive safe integer. Zero and negative values address process
// groups (and -1 every process), so probing them says nothing about a single holder: such records are malformed.
const validPid = (pid) => Number.isSafeInteger(pid) && pid > 0;

// A holder is provably dead only when the probe reports ESRCH. Any other failure -- EPERM (alive, not ours) or a PID the
// platform rejects outright (ERR_INVALID_ARG_TYPE beyond pid_t) -- proves nothing, so the holder counts as alive.
function provablyDead(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

// Only a lock from a dead process on THIS host is ever reclaimed (legacy records without a token included).
export const deadLocalHolder = (holder) => Boolean(holder) && holder.host === os.hostname() && validPid(holder.pid) && provablyDead(holder.pid);

export function ownsRecord(text, owner) {
  const holder = holderOf(text);
  return Boolean(holder) && typeof owner?.token === "string" && holder.token === owner.token && holder.pid === owner.pid && holder.host === owner.host;
}

// A file our exclusive create made but whose write failed holds a prefix (possibly empty) of our unique record.
export const isOwnPartialRecord = (text, intended) => typeof text === "string" && intended.startsWith(text);

// The lock's current text, null when absent, UNREADABLE otherwise (never removed, never reclaimed).
async function readText(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    return error.code === "ENOENT" ? null : UNREADABLE;
  }
}

// Runs `work` while holding the exclusive guard. { busy: true } when the guard stays held past waitMs (0: one try);
// { absent: true } when the lock's directory no longer exists.
export async function withGuard(file, work, { waitMs = 0 } = {}) {
  const guard = `${file}.reclaim`;
  const deadline = Date.now() + waitMs;
  let handle;
  for (let delay = 5; ; delay = Math.min(delay * 2, 20)) {
    try {
      handle = await open(guard, "wx", 0o600);
      break;
    } catch (error) {
      if (error.code === "ENOENT") return { absent: true };
      if (error.code !== "EEXIST") throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
      const left = deadline - Date.now();
      if (left <= 0) return { busy: true };
      await sleep(Math.min(delay, left));
    }
  }
  try {
    await handle.close();
    return { value: await work() };
  } finally {
    await rm(guard, { force: true });
  }
}

// Removes a stale lock only if it is still EXACTLY the record observed as stale and that record is a dead local holder.
// Several processes can observe the same stale lock at once; the guard admits one remover at a time and the re-read
// refuses a lock that changed meanwhile (for example a faster reclaimer's live lock). A busy guard fails safe (false).
export async function reclaimStaleLock(file, observed) {
  const result = await withGuard(file, async () => {
    const current = await readText(file);
    if (current === null) return true; // already reclaimed by another process: contend for a fresh lock
    if (current !== observed || !deadLocalHolder(holderOf(current))) return false;
    await rm(file, { force: true });
    return true;
  });
  if (result.absent) throw archiveError("ARCHIVE_CHECKPOINT_INVALID");
  return !result.busy && result.value;
}

// After our exclusive create succeeded but writing the record failed: remove the file only while it still holds a
// prefix of our own record.
export async function removeOwnPartialLock(file, intended, { waitMs = GUARD_WAIT_MS } = {}) {
  const result = await withGuard(file, async () => {
    const current = await readText(file);
    if (!isOwnPartialRecord(current, intended)) return false;
    await rm(file, { force: true });
    return true;
  }, { waitMs });
  return Boolean(result.value);
}

// Takes the lock or throws ARCHIVE_LOCKED; returns the owner ({ token, pid, host }) that alone may release it.
export async function acquireLocalLock(file) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const owner = Object.freeze({ token: crypto.randomUUID(), pid: process.pid, host: os.hostname() });
    const intended = lockRecord({ pid: owner.pid, host: owner.host, at: new Date().toISOString(), token: owner.token });
    let handle;
    try {
      handle = await open(file, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
      const observed = await readText(file);
      if (deadLocalHolder(holderOf(observed)) && await reclaimStaleLock(file, observed)) continue;
      throw archiveError("ARCHIVE_LOCKED");
    }
    try {
      try {
        await handle.writeFile(intended);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      await removeOwnPartialLock(file, intended).catch(() => false);
      throw archiveError("ARCHIVE_CHECKPOINT_INVALID", error);
    }
    return owner;
  }
  throw archiveError("ARCHIVE_LOCKED");
}

// Removes the lock only if it is still this owner's record. "released" | "not_owner" (left byte-for-byte) | "absent" |
// "guard_busy" (a guard that never clears, e.g. left by a crash: the lock stays, fail-safe). Never throws for these.
export async function releaseLocalLock(file, owner, { waitMs = GUARD_WAIT_MS } = {}) {
  const result = await withGuard(file, async () => {
    const current = await readText(file);
    if (current === null) return "absent";
    if (!ownsRecord(current, owner)) return "not_owner";
    await rm(file, { force: true });
    return "released";
  }, { waitMs });
  if (result.absent) return "absent";
  return result.busy ? "guard_busy" : result.value;
}
