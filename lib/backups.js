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
import { ENV_LIMITS, intSetting } from "./envConfig.js";

const SNAPSHOT_PREFIX = "snapshot-";
// Matches the ids snapshot() generates; anything else could escape the backups directory.
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{6}$/;

const INDEX_FILE = "index.json";
const DAY_MS = 24 * 60 * 60 * 1000;
const SETTINGS = Object.freeze({
  retentionDays: "BACKUP_RETENTION_DAYS",
  maxSafetySnapshots: "BACKUP_MAX_SAFETY_SNAPSHOTS",
  maxSnapshots: "BACKUP_MAX_SNAPSHOTS",
});

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Reads the retention settings through the #86 helper (defaults and ranges in lib/envConfig.js); unset or
// empty means the default, anything but a positive integer in range throws (the store is created at startup,
// so an invalid value stops the server and the recovery CLI). The #80 "must be a positive integer" message
// is kept, with the range added.
export function backupConfig(env = process.env) {
  const config = {};
  for (const [key, name] of Object.entries(SETTINGS)) {
    try {
      config[key] = intSetting(env, name);
    } catch {
      throw new Error(`${name} must be a positive integer from ${ENV_LIMITS[name].min} to ${ENV_LIMITS[name].max}`);
    }
  }
  return config;
}

const positiveInteger = (value, name) => {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
};

// Ids are generated from createdAt ("2026-12-01T08-00-00.000Z-<hex>"), so the id carries the timestamp.
const idCreatedAt = (id) => id.slice(0, 24).replace(/^(.{13})-(..)-/, "$1:$2:");
const isoTimestamp = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
const TRIGGER = /^[a-z][a-z-]{0,39}$/;
// Only names snapshot() could have generated (a real UTC time) are snapshots. Anything else in backups/
// (an operator's copy, an editor backup) is ignored: never listed, parsed, indexed or deleted.
const generatedId = (id) => SNAPSHOT_ID.test(id) && isoTimestamp(idCreatedAt(id));

// A generated-name regular file whose content is definitely bad (invalid JSON, not a snapshot object, or an
// entry that cannot be read as a file). It stays in the index so the index still matches the directory and
// the file is not re-parsed on every listing, but it is never listed or pruned: the operator removes it (see
// the runbook). Its size and mtime are kept, so an edited or replaced file is checked again. Transient and
// permission errors are never quarantined (see loadIndex).
const QUARANTINED = "quarantined";
const quarantinedEntry = (id, stat) => ({
  id, createdAt: idCreatedAt(id), trigger: QUARANTINED, patients: 0, visits: 0,
  size: stat?.size ?? null, mtimeMs: stat?.mtimeMs ?? null,
});
const snapshotShape = (content) => plainObject(content) && Array.isArray(content.patients) && Array.isArray(content.visits);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const createdMs = (entry) => {
  const at = Date.parse(entry.createdAt);
  return Number.isNaN(at) ? Date.parse(idCreatedAt(entry.id)) : at;
};

// Pure retention policy over index entries sorted oldest first. Returns the ids to delete, oldest first.
// keep: the id just written, which is never pruned (restore and revert report it as their safety snapshot).
export function snapshotsToPrune(allEntries, { now, retentionDays, maxSafetySnapshots, maxSnapshots, keep = null }) {
  const entries = allEntries.filter((e) => e.trigger !== QUARANTINED);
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

// Every field is checked; one bad entry makes the whole index untrusted and it is rebuilt from the files.
const validEntry = (e) => plainObject(e) && typeof e.id === "string" && generatedId(e.id)
  && isoTimestamp(e.createdAt) && e.createdAt === idCreatedAt(e.id)
  && typeof e.trigger === "string" && TRIGGER.test(e.trigger)
  && Number.isSafeInteger(e.patients) && e.patients >= 0 && Number.isSafeInteger(e.visits) && e.visits >= 0;

const indexEntry = ({ id, createdAt, trigger, patients, visits }) => ({
  id,
  createdAt,
  trigger,
  patients: Array.isArray(patients) ? patients.length : 0,
  visits: Array.isArray(visits) ? visits.length : 0,
});

// One promise chain per resolved backups directory, shared by every createBackups() instance in this
// process, so snapshot writes, index updates and pruning on one directory never interleave. Separate OS
// processes on one data directory are not supported (one server per volume; stop it before recovery).
const directoryQueues = new Map();
function serialized(dir, task) {
  const key = path.resolve(dir);
  const run = (directoryQueues.get(key) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  directoryQueues.set(key, tail);
  tail.then(() => { if (directoryQueues.get(key) === tail) directoryQueues.delete(key); });
  return run;
}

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

  // Snapshots are regular files (readdir entry types do not follow symlinks) with generated names.
  // Directories, symlinks and other entries are never listed, read, indexed, restored or pruned.
  async function listSnapshotIds() {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT") return { ids: [], skipped: 0 };
      throw err;
    }
    const ids = [];
    let skipped = 0;
    for (const entry of entries) {
      const n = entry.name;
      if (!n.startsWith(SNAPSHOT_PREFIX) || !n.endsWith(".json")) continue;
      const id = n.slice(SNAPSHOT_PREFIX.length, -".json".length);
      if (!generatedId(id)) continue;
      if (entry.isFile()) ids.push(id);
      else skipped++;
    }
    return { ids: ids.sort(), skipped };
  }

  // Reads one snapshot body without following a symlink: lstat must show a regular file.
  async function readSnapshotFile(id) {
    try {
      if (!(await fs.lstat(snapshotPath(id))).isFile()) throw new Error(`No snapshot with id ${id}`);
      return JSON.parse(await fs.readFile(snapshotPath(id), "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") throw new Error(`No snapshot with id ${id}`);
      if (err instanceof SyntaxError) throw new Error("Invalid snapshot");
      throw err;
    }
  }

  // Always re-reads the file (never trusts a quarantine mark, which may be stale); bad content still fails.
  async function readSnapshot(id) {
    if (!generatedId(id)) throw new Error(`No snapshot with id ${id}`);
    return readSnapshotFile(id);
  }

  // Snapshots run one at a time per directory, so lastKey always reflects the most recently read state
  // and two instances on one directory cannot both read the index before either prunes.
  const snapshot = (trigger) => serialized(dir, () => takeSnapshot(trigger));

  // Resolves to the new snapshot id, or null when nothing changed since the last one.
  async function takeSnapshot(trigger) {
    const { patients, visits } = await source.readState();
    const key = JSON.stringify({ patients, visits });
    if (key === lastKey) return null;

    await fs.mkdir(dir, { recursive: true });
    const index = await loadIndex();
    // Ids sort in creation order: never reuse or go behind the newest snapshot's millisecond.
    const live = index.filter((e) => e.trigger !== QUARANTINED);
    const last = live.length ? createdMs(live.at(-1)) : -Infinity;
    const createdAt = new Date(Math.max(now().getTime(), last + 1)).toISOString();
    const id = `${createdAt.replace(/:/g, "-")}-${crypto.randomBytes(3).toString("hex")}`;
    const clinicId = typeof source.clinicId === "function" ? source.clinicId() : null;
    await writeJson(snapshotPath(id), { id, createdAt, trigger, ...(clinicId ? { clinicId } : {}), patients, visits });

    const entries = [...index, indexEntry({ id, createdAt, trigger, patients, visits })].sort(byId);
    const pruned = new Set(snapshotsToPrune(entries, { ...policy, now: now(), keep: id }));
    // The index is written before the files go, so it never names a file that no longer exists for long.
    try {
      await writeIndex(entries.filter((e) => !pruned.has(e.id)));
    } catch (err) {
      // Not backed up until the index names it: drop the orphan file so a retry starts clean.
      await fs.rm(snapshotPath(id), { force: true }).catch(() => {});
      throw err;
    }
    // The snapshot is committed (file and index). A failed delete must not fail it: the file is no longer
    // in the index, so the next call sees the mismatch, rebuilds and prunes it again.
    for (const old of pruned) {
      try {
        await fs.rm(snapshotPath(old), { force: true });
      } catch (err) {
        console.error(`backup: snapshot prune deferred (${err.code ?? "error"})`);
      }
    }
    // Only now is this state recorded as backed up; any failure above leaves the next call free to retry.
    lastKey = key;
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
    const { ids, skipped } = await listSnapshotIds();
    const index = await readIndex();
    if (index && index.length === ids.length && index.every((e, i) => e.id === ids[i]) && await quarantineCurrent(index)) return index;
    const rebuilt = [];
    let quarantined = 0;
    let deferred = 0;
    for (const id of ids) {
      let content;
      let stat = null;
      try {
        stat = await fs.lstat(snapshotPath(id));
        content = await readSnapshotFile(id);
      } catch (err) {
        if (/^No snapshot with id/.test(err.message)) continue; // removed meanwhile, or no longer a file
        if (err.message === "Invalid snapshot" || err.code === "EISDIR") {
          content = null; // definitely bad content: quarantine below
        } else {
          // Transient or permission error (EMFILE, EIO, EBUSY, EACCES ...): leave it out of the index without
          // quarantining it. The index then no longer matches the directory, so the next listing rebuilds.
          deferred++;
          continue;
        }
      }
      if (!snapshotShape(content)) {
        rebuilt.push(quarantinedEntry(id, stat));
        quarantined++;
        continue;
      }
      const createdAt = isoTimestamp(content.createdAt) && content.createdAt === idCreatedAt(id) ? content.createdAt : idCreatedAt(id);
      const trigger = typeof content.trigger === "string" && TRIGGER.test(content.trigger) && content.trigger !== QUARANTINED ? content.trigger : "unknown";
      rebuilt.push(indexEntry({ ...content, id, createdAt, trigger }));
    }
    // Value-free diagnostics: counts only, never names or paths.
    if (quarantined) console.error(`backup: ${quarantined} invalid snapshot file(s) quarantined in the index; remove them (see runbook)`);
    if (deferred) console.error(`backup: ${deferred} snapshot file(s) could not be read now; they will be checked again`);
    if (skipped) console.error(`backup: ${skipped} snapshot-named entr(ies) that are not regular files ignored`);
    if (ids.length || index !== null) await writeIndex(rebuilt);
    return rebuilt;
  }

  // A quarantined file that was edited or replaced since it was quarantined is checked again.
  async function quarantineCurrent(index) {
    for (const e of index) {
      if (e.trigger !== QUARANTINED) continue;
      try {
        const stat = await fs.lstat(snapshotPath(e.id));
        if (stat.size !== e.size || stat.mtimeMs !== e.mtimeMs) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  const writeIndex = async (entries) => {
    await fs.mkdir(dir, { recursive: true });
    await writeJson(indexPath, entries);
  };

  // Serialized with snapshots: a rebuild here also writes the index.
  async function listSnapshots() {
    return (await serialized(dir, loadIndex)).filter((e) => e.trigger !== QUARANTINED).map(({ id, createdAt, trigger, patients, visits }) => ({ id, createdAt, trigger, patients, visits }));
  }

  // Protected revision history from the authority (legacy imported entries are labeled, never attributed).
  const listChanges = () => source.listChanges();

  // Validates the snapshot and its clinic, snapshots the current authoritative state, then applies
  // one recovery transaction. Returns the safety snapshot id of what was there.
  // #53: a restore that would drop a saved prescription record is refused (no safety snapshot is taken) unless
  // context.forcePrescription = { reason }. context.onCommitted receives the committed result
  // ({ removedPrescriptions, ... }).
  async function restoreSnapshot(id, context = {}) {
    if (!SNAPSHOT_ID.test(id)) throw new Error(`Invalid snapshot id ${id}`);
    const content = await readSnapshot(id);
    if (!plainObject(content) || !Array.isArray(content.patients) || !Array.isArray(content.visits)) throw new Error("Invalid snapshot");
    const { onCommitted, ...rest } = context;
    let safetyId = null;
    const result = await source.restoreState(
      { snapshotId: id, patients: content.patients, visits: content.visits, clinicId: content.clinicId ?? null },
      { ...rest, beforeApply: async () => { safetyId = await snapshot("before-restore"); } },
    );
    onCommitted?.(result);
    return safetyId;
  }

  // #53: forcePrescription and onCommitted as for restoreSnapshot; --force never overrides the prescription guard.
  // #90: removePrescriptions = { reason } allows deleting a visit that has medication entries (audited).
  async function revertChange(id, { force = false, actor, forcePrescription, removePrescriptions, onCommitted } = {}) {
    let safetyId = null;
    const result = await source.revertChange(id, { force, actor, forcePrescription, removePrescriptions, beforeApply: async () => { safetyId = await snapshot("before-revert"); } });
    onCommitted?.(result);
    return safetyId;
  }

  return {
    snapshot, listSnapshots, readSnapshot, listChanges, restoreSnapshot, revertChange,
    close: () => ownStore?.close(),
  };
}
