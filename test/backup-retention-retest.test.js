// Round 5 re-test coverage for #80 (Claude tester). All records and filesystem paths are synthetic.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createBackups, snapshotsToPrune, backupConfig } from "../lib/backups.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const START = Date.parse("2026-12-01T00:00:00.000Z");
const DAY = 86400000;
const policy = { retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 };

const entry = (offsetMs, trigger, n = 0) => {
  const createdAt = new Date(START + offsetMs).toISOString();
  return { id: `${createdAt.replace(/:/g, "-")}-${n.toString(16).padStart(6, "0")}`, createdAt, trigger, patients: 0, visits: 0 };
};

async function fixture(t, options = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Cat", species: "cat" }] });
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const backups = createBackups({ dir, store: temp.store, now: () => new Date(START), ...options });
  return { temp, dir, backups };
}

// A file an operator dropped or copied into backups/ whose name is not a generated id.
const STRAY = "snapshot-manual-copy.json";
const strayBody = JSON.stringify({ id: "manual-copy", createdAt: "2026-11-30T00:00:00.000Z", trigger: "scheduled", patients: [], visits: [] });

test("#80 re-test unit: the hard cap never prunes the snapshot just written, even when every other file is a scheduled snapshot in its window", () => {
  const scheduled = Array.from({ length: 5 }, (_, i) => entry(i * 1000, "scheduled", i));
  const safety = entry(10_000, "before-restore", 99);
  const entries = [...scheduled, safety];
  const now = new Date(START + DAY);
  assert.deepEqual(snapshotsToPrune(entries, { ...policy, maxSnapshots: 1, maxSafetySnapshots: 1, now, keep: safety.id }), [],
    "the safety snapshot just written is the one restore reports and must survive the hard cap");
  assert.deepEqual(snapshotsToPrune(entries, { ...policy, maxSnapshots: 1, now }), [safety.id],
    "without keep, only the safety snapshot is eligible under the hard cap");
  for (const bad of ["+5", "5 ", "٥", "5\n"]) assert.throws(() => backupConfig({ BACKUP_RETENTION_DAYS: bad }), /positive integer/, JSON.stringify(bad));
});

test("#80 re-test integration: a stray snapshot-*.json file with a non-generated name does not break snapshots or the index", async (t) => {
  const { dir, backups } = await fixture(t);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, STRAY), strayBody);
  const id = await backups.snapshot("scheduled");
  assert.ok(id, "a scheduled snapshot must still be written when an unrelated file sits in backups/");

  // With a valid index, listing must not open any snapshot file (AC3), stray file or not.
  const originalRead = fs.readFile;
  const bodies = [];
  const spy = mock.method(fs, "readFile", async function (file, ...args) {
    if (path.basename(String(file)).startsWith("snapshot-")) bodies.push(path.basename(String(file)));
    return originalRead.call(this, file, ...args);
  });
  t.after(() => spy.mock.restore());
  await backups.listSnapshots();
  await backups.listSnapshots();
  spy.mock.restore();
  assert.deepEqual(bodies, [], "the index must stay valid, so listing reads no snapshot bodies");
});

// #140 DB-07: "a failed prune after the index commit" tested deleting snapshot FILES after the index commit. The snapshot row, its id and the pruned rows now commit in ONE database transaction, so
// there is no file delete that can fail after the commit. The database equivalent (a failed write commits nothing and
// the unchanged state is retried) is test/backup-retention.test.js "pruning deletes rows in the snapshot's own transaction".

test("#80 re-test end-to-end: the recovery CLI can still list and restore with a stray file in backups/", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Dog", species: "dog" }] });
  t.after(() => temp.close());
  const morning = await temp.store.snapshot();
  await temp.store.upsertPatient({ id: "p-0001", notes: "afternoon edit" }, { source: "test", sessionId: "s" });
  await temp.store.close();
  const dataDir = path.dirname(temp.patientsPath);
  await fs.writeFile(path.join(dataDir, "backups", STRAY), strayBody);

  const run = async (args) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts/restore.js"), "--data-dir", dataDir, ...args], {
      cwd: ROOT, env: { ...process.env, BACKUP_RETENTION_DAYS: "", BACKUP_MAX_SAFETY_SNAPSHOTS: "", BACKUP_MAX_SNAPSHOTS: "" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
    const [status] = await once(child, "close");
    clearTimeout(timer);
    return { status, stdout, stderr };
  };
  const listed = await run(["list-snapshots"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`^${morning}  `, "m"));
  const restored = await run(["restore", morning]);
  assert.equal(restored.status, 0, `restore must not fail because of an unrelated file: ${restored.stderr}`);
  assert.equal((await temp.store.listPatients())[0].notes, undefined);
});
