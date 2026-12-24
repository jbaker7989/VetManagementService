// Round 5 re-test 2 for #80 (Claude tester): generated-looking files that cannot be read as snapshots,
// symlinked snapshots and repeated prune failures. All records and filesystem paths are synthetic.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createBackups, snapshotsToPrune } from "../lib/backups.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const START = Date.parse("2026-12-01T00:00:00.000Z");
const DAY = 86400000;
// A name snapshot() could have generated, dated before START so it sorts first.
const GENERATED_NAME = "snapshot-2026-11-30T00-00-00.000Z-abcdef.json";

async function fixture(t, options = {}) {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Cat", species: "cat" }] });
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  await fs.mkdir(dir, { recursive: true });
  const backups = createBackups({ dir, store: temp.store, now: () => new Date(START), ...options });
  return { temp, dir, backups };
}

function spyBodyReads(t) {
  const originalRead = fs.readFile;
  const bodies = [];
  const spy = mock.method(fs, "readFile", async function (file, ...args) {
    if (path.basename(String(file)).startsWith("snapshot-")) bodies.push(path.basename(String(file)));
    return originalRead.call(this, file, ...args);
  });
  t.after(() => spy.mock.restore());
  return { bodies, restore: () => spy.mock.restore() };
}

test("#80 re-test 2 unit: retention is unaffected by an entry the index could never hold (pruning works only on index entries)", () => {
  const createdAt = new Date(START).toISOString();
  const ok = { id: `${createdAt.replace(/:/g, "-")}-000001`, createdAt, trigger: "before-restore", patients: 0, visits: 0 };
  // Three failed prunes in a row leave the same old safety snapshots; each call must name them again.
  const leftovers = [1, 2, 3].map((n) => ({ ...ok, id: ok.id.replace(/0001$/, `000${n + 1}`) }));
  const entries = [ok, ...leftovers];
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.deepEqual(snapshotsToPrune(entries, { retentionDays: 30, maxSafetySnapshots: 1, maxSnapshots: 1000, now: new Date(START + DAY), keep: leftovers.at(-1).id }),
      entries.slice(0, -1).map((e) => e.id));
  }
});

test("#80 re-test 2 integration: a generated-name file holding invalid JSON is ignored once, not re-parsed on every listing", async (t) => {
  const { dir, backups } = await fixture(t);
  await fs.writeFile(path.join(dir, GENERATED_NAME), "{ not json");
  const id = await backups.snapshot("scheduled");
  assert.ok(id, "an unreadable snapshot file must not stop a new snapshot");
  const listed = await backups.listSnapshots();
  assert.deepEqual(listed.map((s) => s.id), [id]);
  const spy = spyBodyReads(t);
  await backups.listSnapshots();
  await backups.listSnapshots();
  spy.restore();
  assert.deepEqual(spy.bodies, [], "with nothing changed on disk, listing must not reopen snapshot bodies (AC3)");
});

test("#80 re-test 2 integration: a generated-name entry that is a directory or a symlink to one does not break snapshots", async (t) => {
  const { temp, dir, backups } = await fixture(t);
  await fs.mkdir(path.join(dir, GENERATED_NAME));
  const outside = path.join(path.dirname(temp.patientsPath), "elsewhere");
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(dir, "snapshot-2026-11-30T00-00-01.000Z-abcdef.json"));
  let id = null;
  let error = null;
  try { id = await backups.snapshot("scheduled"); } catch (err) { error = err; }
  assert.equal(error, null, `an unreadable entry in backups/ must not stop every snapshot (${error?.code ?? error?.message})`);
  assert.ok(id);
});

test("#80 re-test 2 integration: a symlinked snapshot is never followed outside backups/ and pruning removes only the link", async (t) => {
  const { temp, dir, backups } = await fixture(t, { maxSafetySnapshots: 1 });
  const outsideFile = path.join(path.dirname(temp.patientsPath), "outside-snapshot.json");
  const body = { id: "2026-11-30T00-00-00.000Z-abcdef", createdAt: "2026-11-30T00:00:00.000Z", trigger: "before-revert", patients: [{ id: "p-9999", name: "Outside Pet", species: "dog" }], visits: [] };
  await fs.writeFile(outsideFile, JSON.stringify(body));
  await fs.symlink(outsideFile, path.join(dir, GENERATED_NAME));
  const listed = await backups.listSnapshots();
  assert.ok(!listed.some((s) => s.id === body.id), "a symlink pointing outside backups/ must not be listed as a snapshot");
  await assert.rejects(backups.readSnapshot(body.id), "reading a snapshot must not follow a symlink out of backups/");
  await backups.snapshot("before-restore");
  assert.ok(await fs.stat(outsideFile), "pruning must never delete the symlink's target");
});

test("#80 re-test 2 integration: repeated prune failures keep returning ids, log only the code, and the prune succeeds once deletes work", async (t) => {
  const { temp, dir, backups } = await fixture(t, { maxSafetySnapshots: 1 });
  const first = await backups.snapshot("shutdown");
  const firstPath = path.join(dir, `snapshot-${first}.json`);
  const originalRm = fs.rm;
  const rmSpy = mock.method(fs, "rm", async function (target, ...args) {
    if (String(target) === firstPath) throw Object.assign(new Error(`Synthetic prune failure ${firstPath}`), { code: "EBUSY" });
    return originalRm.call(this, target, ...args);
  });
  const logs = [];
  const logSpy = mock.method(console, "error", (...args) => { logs.push(args.join(" ")); });
  t.after(() => { rmSpy.mock.restore(); logSpy.mock.restore(); });
  const ids = [];
  for (let i = 0; i < 3; i++) {
    await temp.store.upsertPatient({ id: "p-0001", notes: `Changed synthetic record ${i}` });
    ids.push(await backups.snapshot("before-revert"));
  }
  rmSpy.mock.restore();
  logSpy.mock.restore();
  assert.ok(ids.every(Boolean), "every committed snapshot returns its id");
  assert.equal(new Set(ids).size, 3);
  assert.ok(logs.length >= 3, "each failed prune is logged");
  assert.ok(logs.every((line) => !line.includes(dir)), "logs carry the error code only, never paths");
  await assert.doesNotReject(fs.stat(firstPath), "the undeletable file is still on disk");
  await temp.store.upsertPatient({ id: "p-0001", notes: "Final synthetic change" });
  const last = await backups.snapshot("before-restore");
  const files = (await fs.readdir(dir)).filter((n) => n.startsWith("snapshot-"));
  assert.deepEqual(files, [`snapshot-${last}.json`], "once deletes work, every leftover safety snapshot is pruned");
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [last]);
});

test("#80 re-test 2 end-to-end: the recovery CLI lists and restores past a corrupt generated-name file", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Synthetic Dog", species: "dog" }] });
  t.after(() => temp.close());
  const morning = await temp.store.snapshot();
  await temp.store.upsertPatient({ id: "p-0001", notes: "afternoon edit" }, { source: "test", sessionId: "s" });
  await temp.store.close();
  const dataDir = path.dirname(temp.patientsPath);
  await fs.writeFile(path.join(dataDir, "backups", GENERATED_NAME), "{ not json");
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
  assert.equal(listed.stdout.trim().split("\n").length, 1, listed.stdout);
  const restored = await run(["restore", morning]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(JSON.parse(await fs.readFile(temp.patientsPath, "utf8"))[0].notes, undefined);
});
