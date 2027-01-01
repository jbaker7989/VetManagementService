// Point-in-time snapshots of the authoritative clinic state plus recovery operations
// (see scripts/restore.js). Snapshots are BACKUP rows read from the transactional authority
// (lib/store.js); they never become authority themselves. Restore and revert run as recovery
// transactions inside the authority, keep every prior audit event and add their own evidence.
// Snapshot retention only deletes old snapshot rows, never audit events or protected revisions.
// #80: retention is by trigger and age. Record edits take no snapshot of their own (the authority keeps a
// protected before/after revision of every change); "scheduled" snapshots are kept for BACKUP_RETENTION_DAYS
// and safety snapshots (before-restore, before-revert, shutdown) as the newest BACKUP_MAX_SAFETY_SNAPSHOTS.
// BACKUP_MAX_SNAPSHOTS is an overall hard cap that never removes a scheduled snapshot inside its window.
// #140 DB-07: snapshots live in the authority's `snapshots` table (SQLite or PostgreSQL) as a gzip JSON body with the
// SHA-256 of the stored bytes; listing reads metadata columns only. Snapshot files left in backups/ by earlier versions
// are imported once (verified by hash and content, then renamed `.imported`, never deleted).

import { promises as fs } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createStore } from "./store.js";
import { ENV_LIMITS, intSetting } from "./envConfig.js";

const SNAPSHOT_PREFIX = "snapshot-";
// Matches the ids snapshot() generates; anything else could escape the backups directory.
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{6}$/;

// #140: the pre-database sidecar index and imported files keep their bytes under this suffix.
const LEGACY_INDEX_FILE = "index.json";
const IMPORTED_SUFFIX = ".imported";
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

// #140: a row whose body fails its hash, gunzip, JSON or shape check is marked quarantined in the database. It is
// never listed, restored or pruned (snapshotsToPrune skips the "quarantined" trigger): the operator removes it
// (see the runbook).
const QUARANTINED = "quarantined";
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

const sha256Of = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
// Port row for one snapshot: gzip JSON body (clinic binding plus both collections) and the SHA-256 of those bytes.
function snapshotRow({ id, createdAt, trigger, clinicId, patients, visits, photos }) {
  const body = gzipSync(Buffer.from(JSON.stringify({ ...(clinicId ? { clinicId } : {}), patients, visits, photos }), "utf8"));
  return { id, createdAt, trigger, patients: patients.length, visits: visits.length, clinicId: clinicId ?? null, sha256: sha256Of(body), body };
}
// Policy entry for one listed row; quarantined rows keep their place but are never pruned.
const entryOf = (row) => ({ id: row.id, createdAt: row.createdAt, trigger: row.quarantined ? QUARANTINED : row.trigger, patients: row.patients, visits: row.visits });

// One promise chain per resolved backups directory, shared by every createBackups() instance in this
// process, so the legacy file import and snapshot writes never interleave. Across processes the database
// write transaction decides the id order and pruning.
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
// authority: the store's authority port (lib/store.js passes it); otherwise the given store's backups.authority.
export function createBackups({
  patientsPath,
  visitsPath,
  dir,
  retentionDays,
  maxSafetySnapshots,
  maxSnapshots,
  now = () => new Date(),
  store,
  authority,
}) {
  const env = backupConfig();
  const policy = {
    retentionDays: positiveInteger(retentionDays ?? env.retentionDays, "retentionDays"),
    maxSafetySnapshots: positiveInteger(maxSafetySnapshots ?? env.maxSafetySnapshots, "maxSafetySnapshots"),
    maxSnapshots: positiveInteger(maxSnapshots ?? env.maxSnapshots, "maxSnapshots"),
  };
  const ownStore = store ? null : createStore({ patientsPath, visitsPath });
  const source = store ?? ownStore;
  const db = authority ?? source.backups?.authority;
  if (typeof db?.read !== "function" || typeof db?.write !== "function") throw new Error("Snapshots need the clinic storage authority");
  let lastKey = null;
  let imported = null;
  // Files left in place as invalid or conflicting, by size and mtime: an unchanged one is not parsed again (#80 AC3),
  // an edited or replaced one is.
  const leftInPlace = new Map();

  const snapshotPath = (id) => path.join(dir, `${SNAPSHOT_PREFIX}${id}.json`);
  const legacyIndexPath = path.join(dir, LEGACY_INDEX_FILE);

  // Generated-name regular files only (readdir entry types do not follow symlinks). Anything else is ignored.
  async function legacySnapshotIds() {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return [];
      throw err;
    }
    const ids = [];
    for (const entry of entries) {
      const n = entry.name;
      if (!entry.isFile() || !n.startsWith(SNAPSHOT_PREFIX) || !n.endsWith(".json")) continue;
      const id = n.slice(SNAPSHOT_PREFIX.length, -".json".length);
      if (generatedId(id)) ids.push(id);
    }
    return ids.sort();
  }

  const sameContent = (row, content) => {
    try {
      if (sha256Of(row.body) !== row.sha256) return false;
      const stored = JSON.parse(gunzipSync(row.body));
      return JSON.stringify(stored.patients) === JSON.stringify(content.patients) && JSON.stringify(stored.visits) === JSON.stringify(content.visits);
    } catch {
      return false;
    }
  };

  // #140 AC4: one pass per instance (retried after a failure). Each file is inserted (or found, after a crash between
  // insert and rename), read back and verified, then renamed. Value-free diagnostics: counts only.
  async function importLegacyFiles() {
    const ids = await legacySnapshotIds();
    let done = 0;
    let bad = 0;
    let conflicts = 0;
    let deferred = 0;
    let unchanged = 0;
    for (const id of ids) {
      const file = snapshotPath(id);
      let signature;
      try {
        const stat = await fs.lstat(file);
        signature = `${stat.size}:${stat.mtimeMs}`;
      } catch (err) {
        if (err.code !== "ENOENT") deferred++;
        continue;
      }
      if (leftInPlace.get(id) === signature) { unchanged++; continue; }
      leftInPlace.delete(id);
      const leave = () => leftInPlace.set(id, signature);
      let content;
      try {
        content = JSON.parse(await fs.readFile(file, "utf8"));
      } catch (err) {
        if (err instanceof SyntaxError || err.code === "EISDIR") { bad++; leave(); continue; }
        if (err.code === "ENOENT") continue;
        deferred++; // transient or permission error (EACCES, EMFILE, EIO ...): never imported as bad; tried again later
        continue;
      }
      if (!snapshotShape(content)) { bad++; leave(); continue; }
      const createdAt = isoTimestamp(content.createdAt) && content.createdAt === idCreatedAt(id) ? content.createdAt : idCreatedAt(id);
      const trigger = typeof content.trigger === "string" && TRIGGER.test(content.trigger) && content.trigger !== QUARANTINED ? content.trigger : "unknown";
      const clinicId = typeof content.clinicId === "string" ? content.clinicId : null;
      const row = snapshotRow({ id, createdAt, trigger, clinicId, patients: content.patients, visits: content.visits });
      await db.write(async (t) => {
        if (!(await t.getSnapshot(id))) await t.insertSnapshot(row);
      });
      const stored = await db.read(async (t) => await t.getSnapshot(id));
      if (!stored || !sameContent(stored, content)) { conflicts++; leave(); continue; }
      await fs.rename(file, `${file}${IMPORTED_SUFFIX}`);
      done++;
    }
    try {
      await fs.rename(legacyIndexPath, `${legacyIndexPath}${IMPORTED_SUFFIX}`);
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
    }
    if (done) console.error(`backup: ${done} snapshot file(s) imported into the database (renamed ${IMPORTED_SUFFIX})`);
    if (bad) console.error(`backup: ${bad} invalid snapshot file(s) not imported; remove them (see runbook)`);
    if (conflicts) console.error(`backup: ${conflicts} snapshot file(s) differ from the database row with the same id; left in place`);
    if (deferred) console.error(`backup: ${deferred} snapshot file(s) could not be read now; they will be checked again`);
    // Files that stayed (unreadable now, invalid, or conflicting) are looked at again on the next listing or snapshot,
    // so a fixed permission or a repaired file is imported without a restart.
    return bad + conflicts + deferred + unchanged === 0;
  }

  const ensureImported = () => {
    imported ??= importLegacyFiles().then((complete) => { if (!complete) imported = null; }, (error) => { imported = null; throw error; });
    return imported;
  };

  // Reads and checks one body. A body that fails its hash, gunzip, JSON or shape check is quarantined for good
  // (bodies never change), and is then never listed, restored or pruned.
  async function readSnapshot(id) {
    if (!generatedId(id)) throw new Error(`No snapshot with id ${id}`);
    await serialized(dir, ensureImported);
    const row = await db.read(async (t) => await t.getSnapshot(id));
    if (!row) throw new Error(`No snapshot with id ${id}`);
    if (row.quarantined) throw new Error("Invalid snapshot");
    let content;
    try {
      if (sha256Of(row.body) !== row.sha256) throw new Error("hash");
      content = JSON.parse(gunzipSync(row.body));
      if (!snapshotShape(content)) throw new Error("shape");
    } catch {
      await db.write(async (t) => { await t.quarantineSnapshot(id); });
      console.error("backup: 1 invalid snapshot quarantined in the database; remove it (see runbook)");
      throw new Error("Invalid snapshot");
    }
    const clinicId = typeof content.clinicId === "string" ? content.clinicId : null;
    return { id: row.id, createdAt: row.createdAt, trigger: row.trigger, ...(clinicId ? { clinicId } : {}), patients: content.patients, visits: content.visits,
      ...(content.photos === undefined ? {} : { photos: content.photos }) };
  }

  // Snapshots run one at a time per directory in this process, so lastKey always reflects the most recently read
  // state. Across processes, the id, the insert and pruning happen in ONE write transaction.
  // #179: options.fence(t), when given, runs before the insert and may throw to commit nothing
  // (a scheduled snapshot whose interval claim is no longer held).
  const snapshot = (trigger, options) => serialized(dir, () => takeSnapshot(trigger, options));

  // Inside the caller's write transaction t: allocates the next id, inserts the row and prunes, all in t.
  async function insertSnapshotIn(t, { trigger, clinicId, patients, visits, photos }) {
    const index = (await t.listSnapshots()).map(entryOf);
    // Ids sort in creation order: never reuse or go behind the newest snapshot's millisecond.
    const live = index.filter((e) => e.trigger !== QUARANTINED);
    const last = live.length ? createdMs(live.at(-1)) : -Infinity;
    const createdAt = new Date(Math.max(now().getTime(), last + 1)).toISOString();
    const newId = `${createdAt.replace(/:/g, "-")}-${crypto.randomBytes(3).toString("hex")}`;
    await t.insertSnapshot(snapshotRow({ id: newId, createdAt, trigger, clinicId, patients, visits, photos }));
    const entries = [...index, { id: newId, createdAt, trigger, patients: patients.length, visits: visits.length }].sort(byId);
    for (const old of snapshotsToPrune(entries, { ...policy, now: now(), keep: newId })) await t.deleteSnapshot(old);
    return newId;
  }

  // Resolves to the new snapshot id, or null when nothing changed since the last one.
  async function takeSnapshot(trigger, { fence } = {}) {
    await ensureImported();
    // The read captures records and links at one point in time. Detached blobs and provenance are retained, so
    // an intervening detach cannot invalidate the references before the snapshot row commits.
    const state = await db.read((t) => source.readSnapshotState(t));
    const key = JSON.stringify(state);
    if (key === lastKey) return null;
    const id = await db.write(async (t) => {
      await fence?.(t);
      return await insertSnapshotIn(t, { trigger, ...state });
    });
    // Only now is this state recorded as backed up; any failure above leaves the next call free to retry.
    lastKey = key;
    return id;
  }

  // #131 (review finding 2): the safety snapshot of a restore or revert is written INSIDE the recovery write
  // transaction, from the state that transaction read, so it is committed only with a successful recovery and a
  // refusal or failure inside the transaction leaves no snapshot. Same contents, trigger, id order, pruning and
  // "nothing changed" rule as takeSnapshot. run(context) calls the store. The id, insert and pruning are ordered by
  // the database write transaction; the directory queue is not held across the store call, so nothing the recovery
  // waits on can queue behind it.
  async function withSafetySnapshot(trigger, run) {
    let key = null;
    const context = {
      // Outside the transaction, after the store's precheck (as before): import any legacy snapshot files.
      beforeApply: () => serialized(dir, ensureImported),
      snapshotBefore: async (t, records) => {
        const state = await source.readSnapshotState(t, records);
        const candidate = JSON.stringify(state);
        if (candidate === lastKey) return null;
        const id = await insertSnapshotIn(t, { trigger, ...state });
        key = candidate;
        return id;
      },
    };
    const result = await run(context);
    // Committed: only now is this state recorded as backed up.
    if (result?.safetySnapshotId && key !== null) lastKey = key;
    return result;
  }

  async function listSnapshots() {
    await serialized(dir, ensureImported);
    return (await db.read(async (t) => await t.listSnapshots()))
      .filter((row) => !row.quarantined)
      .map(({ id, createdAt, trigger, patients, visits }) => ({ id, createdAt, trigger, patients, visits }));
  }

  // Protected revision history from the authority (legacy imported entries are labeled, never attributed).
  const listChanges = () => source.listChanges();

  // Validates the snapshot and its clinic, snapshots the current authoritative state, then applies
  // one recovery transaction. Returns the safety snapshot id of what was there.
  // #53: a restore that would drop a saved prescription record is refused (no safety snapshot is committed) unless
  // context.forcePrescription = { reason }. context.onCommitted receives the committed result
  // ({ removedPrescriptions, ... }).
  async function restoreSnapshot(id, context = {}) {
    if (!SNAPSHOT_ID.test(id)) throw new Error(`Invalid snapshot id ${id}`);
    const content = await readSnapshot(id);
    if (!plainObject(content) || !Array.isArray(content.patients) || !Array.isArray(content.visits)) throw new Error("Invalid snapshot");
    const { onCommitted, ...rest } = context;
    const result = await withSafetySnapshot("before-restore", (safety) => source.restoreState(
      { snapshotId: id, patients: content.patients, visits: content.visits, clinicId: content.clinicId ?? null, photos: content.photos },
      { ...rest, ...safety },
    ));
    onCommitted?.(result);
    return result?.safetySnapshotId ?? null;
  }

  // #53: forcePrescription and onCommitted as for restoreSnapshot; --force never overrides the prescription guard.
  // #90: removePrescriptions = { reason } allows deleting a visit that has medication entries (audited).
  async function revertChange(id, { force = false, actor, forcePrescription, removePrescriptions, onCommitted } = {}) {
    const result = await withSafetySnapshot("before-revert", (safety) =>
      source.revertChange(id, { force, actor, forcePrescription, removePrescriptions, ...safety }));
    onCommitted?.(result);
    return result?.safetySnapshotId ?? null;
  }

  return {
    snapshot, listSnapshots, readSnapshot, listChanges, restoreSnapshot, revertChange,
    authority: db,
    close: () => ownStore?.close(),
  };
}
