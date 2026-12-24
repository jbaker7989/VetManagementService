// Point-in-time snapshots of the authoritative clinic state plus recovery operations
// (see scripts/restore.js). Snapshots are BACKUP files read from the transactional authority
// (lib/store.js); they never become authority themselves. Restore and revert run as recovery
// transactions inside the authority, keep every prior audit event and add their own evidence.
// Snapshot retention only deletes old snapshot files, never audit events or protected revisions.
// #80: retention is by trigger and age. Record edits take no snapshot of their own (the authority keeps a
// protected before/after revision of every change); "scheduled" snapshots are kept for BACKUP_RETENTION_DAYS
// and safety snapshots (before-restore, before-revert, shutdown) as the newest BACKUP_MAX_SAFETY_SNAPSHOTS.
// BACKUP_MAX_SNAPSHOTS is an overall hard cap that never removes a scheduled snapshot inside its window.
// backups/index.json lists { id, createdAt, trigger, patients, visits } so listing never parses snapshot bodies.

import { promises as fs } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { writeJson } from "./jsonFile.js";
import { createStore } from "./store.js";

const SNAPSHOT_PREFIX = "snapshot-";
// Matches the ids snapshot() generates; anything else could escape the backups directory.
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{6}$/;

const INDEX_FILE = "index.json";
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULTS = Object.freeze({ retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 });
const SETTINGS = Object.freeze({
  retentionDays: "BACKUP_RETENTION_DAYS",
  maxSafetySnapshots: "BACKUP_MAX_SAFETY_SNAPSHOTS",
  maxSnapshots: "BACKUP_MAX_SNAPSHOTS",
});

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Reads the retention settings; unset or empty means the default, anything but a positive integer throws
// (the store is created at startup, so an invalid value stops the server and the recovery CLI).
export function backupConfig(env = process.env) {
  const config = {};
  for (const [key, name] of Object.entries(SETTINGS)) {
    const raw = env[name];
    if (raw === undefined || raw === "") config[key] = DEFAULTS[key];
    else if (/^[1-9]\d{0,8}$/.test(raw)) config[key] = Number(raw);
    else throw new Error(`${name} must be a positive integer`);
  }
  return config;
}

const positiveInteger = (value, name) => {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
};

const createdMs = (entry) => {
  const at = Date.parse(entry.createdAt);
  // Fall back to the timestamp encoded in the id (ids are generated from createdAt).
  return Number.isNaN(at) ? Date.parse(entry.id.slice(0, 24).replace(/^(.{13})-(..)-/, "$1:$2:")) : at;
};

// Pure retention policy over index entries sorted oldest first. Returns the ids to delete, oldest first.
// keep: the id just written, which is never pruned (restore and revert report it as their safety snapshot).
export function snapshotsToPrune(entries, { now, retentionDays, maxSafetySnapshots, maxSnapshots, keep = null }) {
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  const pruned = new Set();
  const inWindow = (e) => e.trigger === "scheduled" && createdMs(e) >= cutoff;
  for (const e of entries) if (e.trigger === "scheduled" && !inWindow(e) && e.id !== keep) pruned.add(e.id);
  const safety = entries.filter((e) => e.trigger !== "scheduled");
  let excess = safety.length - maxSafetySnapshots;
  for (const e of safety) {
    if (excess <= 0) break;
    if (e.id === keep) continue;
    pruned.add(e.id);
    excess--;
  }
  let remaining = entries.length - pruned.size;
  for (const e of safety) {
    if (remaining <= maxSnapshots) break;
    if (e.id === keep || pruned.has(e.id)) continue;
    pruned.add(e.id);
    remaining--;
  }
  return entries.filter((e) => pruned.has(e.id)).map((e) => e.id);
}

const validEntry = (e) => plainObject(e) && typeof e.id === "string" && SNAPSHOT_ID.test(e.id)
  && typeof e.createdAt === "string" && typeof e.trigger === "string"
  && Number.isSafeInteger(e.patients) && e.patients >= 0 && Number.isSafeInteger(e.visits) && e.visits >= 0;

const indexEntry = ({ id, createdAt, trigger, patients, visits }) => ({
  id,
  createdAt,
  trigger,
  patients: Array.isArray(patients) ? patients.length : 0,
  visits: Array.isArray(visits) ? visits.length : 0,
});

// store: the owning clinic store. When omitted (recovery CLI, tests), a store is opened on the same
// data directory, so every read and recovery goes through the same authority.
export function createBackups({
  patientsPath,
  visitsPath,
  dir,
  retentionDays,
  maxSafetySnapshots,
  maxSnapshots,
  now = () => new Date(),
  store,
}) {
  const env = backupConfig();
  const policy = {
    retentionDays: positiveInteger(retentionDays ?? env.retentionDays, "retentionDays"),
    maxSafetySnapshots: positiveInteger(maxSafetySnapshots ?? env.maxSafetySnapshots, "maxSafetySnapshots"),
    maxSnapshots: positiveInteger(maxSnapshots ?? env.maxSnapshots, "maxSnapshots"),
  };
  const ownStore = store ? null : createStore({ patientsPath, visitsPath });
  const source = store ?? ownStore;
  let lastKey = null;

  const snapshotPath = (id) => path.join(dir, `${SNAPSHOT_PREFIX}${id}.json`);
  const indexPath = path.join(dir, INDEX_FILE);

  async function listSnapshotIds() {
    try {
      const names = await fs.readdir(dir);
      return names
        .filter((n) => n.startsWith(SNAPSHOT_PREFIX) && n.endsWith(".json"))
        .map((n) => n.slice(SNAPSHOT_PREFIX.length, -".json".length))
        .sort();
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
  }

  async function readSnapshot(id) {
    try {
      return JSON.parse(await fs.readFile(snapshotPath(id), "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") throw new Error(`No snapshot with id ${id}`);
      if (err instanceof SyntaxError) throw new Error("Invalid snapshot");
      throw err;
    }
  }

  // Snapshots run one at a time so lastKey always reflects the most recently read state.
  let queue = Promise.resolve();
  function snapshot(trigger) {
    const run = queue.then(() => takeSnapshot(trigger));
    queue = run.catch(() => {});
    return run;
  }

  // Resolves to the new snapshot id, or null when nothing changed since the last one.
  async function takeSnapshot(trigger) {
    const { patients, visits } = await source.readState();
    const key = JSON.stringify({ patients, visits });
    if (key === lastKey) return null;

    await fs.mkdir(dir, { recursive: true });
    const index = await loadIndex();
    // Ids sort in creation order: never reuse or go behind the newest snapshot's millisecond.
    const last = index.length ? createdMs(index.at(-1)) : -Infinity;
    const createdAt = new Date(Math.max(now().getTime(), last + 1)).toISOString();
    const id = `${createdAt.replace(/:/g, "-")}-${crypto.randomBytes(3).toString("hex")}`;
    const clinicId = typeof source.clinicId === "function" ? source.clinicId() : null;
    await writeJson(snapshotPath(id), { id, createdAt, trigger, ...(clinicId ? { clinicId } : {}), patients, visits });
    lastKey = key;

    const entries = [...index, indexEntry({ id, createdAt, trigger, patients, visits })];
    const pruned = new Set(snapshotsToPrune(entries, { ...policy, now: now(), keep: id }));
    // The index is written before the files go, so it never names a file that no longer exists for long.
    await writeIndex(entries.filter((e) => !pruned.has(e.id)));
    for (const old of pruned) await fs.rm(snapshotPath(old), { force: true });
    return id;
  }

  async function readIndex() {
    try {
      const entries = JSON.parse(await fs.readFile(indexPath, "utf8"));
      return Array.isArray(entries) && entries.every(validEntry) ? entries : null;
    } catch (err) {
      if (err.code === "ENOENT" || err instanceof SyntaxError) return null;
      throw err;
    }
  }

  // The index is trusted only when it names exactly the snapshot files on disk (another process or an
  // operator may have added or removed one); otherwise it is rebuilt, the only path that parses every file.
  async function loadIndex() {
    const ids = await listSnapshotIds();
    const index = await readIndex();
    if (index && index.length === ids.length && index.every((e, i) => e.id === ids[i])) return index;
    const rebuilt = [];
    for (const id of ids) {
      try {
        const content = await readSnapshot(id);
        if (plainObject(content)) rebuilt.push(indexEntry({ ...content, id, createdAt: typeof content.createdAt === "string" ? content.createdAt : "", trigger: typeof content.trigger === "string" ? content.trigger : "unknown" }));
      } catch (err) {
        // A deleted (pruned concurrently) or unreadable file is left out of the index, never fatal.
        if (!/^(No snapshot with id|Invalid snapshot)/.test(err.message)) throw err;
      }
    }
    if (ids.length || index !== null) await writeIndex(rebuilt);
    return rebuilt;
  }

  const writeIndex = async (entries) => {
    await fs.mkdir(dir, { recursive: true });
    await writeJson(indexPath, entries);
  };

  async function listSnapshots() {
    return (await loadIndex()).map(({ id, createdAt, trigger, patients, visits }) => ({ id, createdAt, trigger, patients, visits }));
  }

  // Protected revision history from the authority (legacy imported entries are labeled, never attributed).
  const listChanges = () => source.listChanges();

  // Validates the snapshot and its clinic, snapshots the current authoritative state, then applies
  // one recovery transaction. Returns the safety snapshot id of what was there.
  async function restoreSnapshot(id, context) {
    if (!SNAPSHOT_ID.test(id)) throw new Error(`Invalid snapshot id ${id}`);
    const content = await readSnapshot(id);
    if (!plainObject(content) || !Array.isArray(content.patients) || !Array.isArray(content.visits)) throw new Error("Invalid snapshot");
    let safetyId = null;
    await source.restoreState(
      { snapshotId: id, patients: content.patients, visits: content.visits, clinicId: content.clinicId ?? null },
      { ...context, beforeApply: async () => { safetyId = await snapshot("before-restore"); } },
    );
    return safetyId;
  }

  async function revertChange(id, { force = false, actor } = {}) {
    let safetyId = null;
    await source.revertChange(id, { force, actor, beforeApply: async () => { safetyId = await snapshot("before-revert"); } });
    return safetyId;
  }

  return {
    snapshot, listSnapshots, readSnapshot, listChanges, restoreSnapshot, revertChange,
    close: () => ownStore?.close(),
  };
}
