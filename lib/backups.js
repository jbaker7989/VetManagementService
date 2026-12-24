// Point-in-time snapshots of the authoritative clinic state plus recovery operations
// (see scripts/restore.js). Snapshots are BACKUP files read from the transactional authority
// (lib/store.js); they never become authority themselves. Restore and revert run as recovery
// transactions inside the authority, keep every prior audit event and add their own evidence.
// Snapshot retention only deletes old snapshot files, never audit events or protected revisions.

import { promises as fs } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { writeJson } from "./jsonFile.js";
import { createStore } from "./store.js";

const SNAPSHOT_PREFIX = "snapshot-";
// Matches the ids snapshot() generates; anything else could escape the backups directory.
const SNAPSHOT_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{6}$/;

const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// store: the owning clinic store. When omitted (recovery CLI, tests), a store is opened on the same
// data directory, so every read and recovery goes through the same authority.
export function createBackups({
  patientsPath,
  visitsPath,
  dir,
  maxSnapshots = Number(process.env.BACKUP_MAX_SNAPSHOTS) || 100,
  store,
}) {
  const ownStore = store ? null : createStore({ patientsPath, visitsPath });
  const source = store ?? ownStore;
  let lastKey = null;

  const snapshotPath = (id) => path.join(dir, `${SNAPSHOT_PREFIX}${id}.json`);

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
    const createdAt = new Date().toISOString();
    const id = `${createdAt.replace(/:/g, "-")}-${crypto.randomBytes(3).toString("hex")}`;
    const clinicId = typeof source.clinicId === "function" ? source.clinicId() : null;
    await writeJson(snapshotPath(id), { id, createdAt, trigger, ...(clinicId ? { clinicId } : {}), patients, visits });
    lastKey = key;

    for (const old of (await listSnapshotIds()).slice(0, -maxSnapshots)) await fs.rm(snapshotPath(old), { force: true });
    return id;
  }

  async function listSnapshots() {
    const snapshots = await Promise.all((await listSnapshotIds()).map(readSnapshot));
    return snapshots.map(({ id, createdAt, trigger, patients, visits }) => ({
      id,
      createdAt,
      trigger,
      patients: Array.isArray(patients) ? patients.length : 0,
      visits: Array.isArray(visits) ? visits.length : 0,
    }));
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
  async function revertChange(id, { force = false, actor, forcePrescription, onCommitted } = {}) {
    let safetyId = null;
    const result = await source.revertChange(id, { force, actor, forcePrescription, beforeApply: async () => { safetyId = await snapshot("before-revert"); } });
    onCommitted?.(result);
    return safetyId;
  }

  return {
    snapshot, listSnapshots, readSnapshot, listChanges, restoreSnapshot, revertChange,
    close: () => ownStore?.close(),
  };
}
