// #80: scheduled snapshots must survive any number of edits. Retention is by trigger and age, change
// edits no longer write "before-change" snapshots, and listSnapshots() reads a sidecar index.
// Synthetic fixtures only.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { promises as fsPromises } from "node:fs";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { fileURLToPath } from "node:url";
// Namespace import so each test fails on its own (not the whole file) before the exports exist.
import * as backupsModule from "../lib/backups.js";
import { createTempStore } from "./helpers/app.js";

const { createBackups } = backupsModule;
const backupConfig = (...args) => backupsModule.backupConfig(...args);
const snapshotsToPrune = (...args) => backupsModule.snapshotsToPrune(...args);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.parse("2026-12-01T08:00:00.000Z");

const entry = (offsetMs, trigger, n = 0) => {
  const createdAt = new Date(START + offsetMs).toISOString();
  return { id: `${createdAt.replace(/:/g, "-")}-${n.toString(16).padStart(6, "0")}`, createdAt, trigger, patients: 0, visits: 0 };
};
const policy = { retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 };

function clock(start = START) {
  let now = start;
  const fn = () => new Date(now);
  fn.advance = (ms) => { now += ms; };
  return fn;
}

const snapshotFiles = async (dir) => (await readdir(dir)).filter((name) => name.startsWith("snapshot-") && name.endsWith(".json"));

// ---------- unit: configuration and the pruning policy ----------

test("#80 unit: backup retention configuration defaults and rejects anything but a positive integer", () => {
  assert.deepEqual(backupConfig({}), { retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 });
  assert.deepEqual(backupConfig({ BACKUP_RETENTION_DAYS: "", BACKUP_MAX_SAFETY_SNAPSHOTS: "", BACKUP_MAX_SNAPSHOTS: "" }),
    { retentionDays: 30, maxSafetySnapshots: 20, maxSnapshots: 1000 }, "empty values from .env.example mean the default");
  assert.deepEqual(backupConfig({ BACKUP_RETENTION_DAYS: "7", BACKUP_MAX_SAFETY_SNAPSHOTS: "5", BACKUP_MAX_SNAPSHOTS: "50" }),
    { retentionDays: 7, maxSafetySnapshots: 5, maxSnapshots: 50 });
  for (const bad of ["0", "-1", "1.5", "abc", "30days", " 30", "1e3", "0x10"]) {
    assert.throws(() => backupConfig({ BACKUP_RETENTION_DAYS: bad }), /BACKUP_RETENTION_DAYS must be a positive integer/, bad);
    assert.throws(() => backupConfig({ BACKUP_MAX_SAFETY_SNAPSHOTS: bad }), /BACKUP_MAX_SAFETY_SNAPSHOTS must be a positive integer/, bad);
    assert.throws(() => backupConfig({ BACKUP_MAX_SNAPSHOTS: bad }), /BACKUP_MAX_SNAPSHOTS must be a positive integer/, bad);
  }
});

test("#80 unit: scheduled snapshots are pruned by age only, safety snapshots by count, and safety snapshots go first under the hard cap", () => {
  const now = new Date(START + 40 * DAY);
  // Hourly scheduled snapshots over 40 days, plus 30 safety snapshots made in the last day.
  const scheduled = Array.from({ length: 40 * 24 }, (_, i) => entry(i * HOUR, "scheduled", i));
  const safety = Array.from({ length: 30 }, (_, i) => entry(39 * DAY + i * 60_000 + 1, i % 2 ? "before-restore" : "before-revert", 5000 + i));
  const all = [...scheduled, ...safety].sort((a, b) => a.id.localeCompare(b.id));

  const pruned = new Set(snapshotsToPrune(all, { ...policy, now }));
  const kept = all.filter((e) => !pruned.has(e.id));
  const cutoff = now.getTime() - 30 * DAY;
  assert.ok(kept.filter((e) => e.trigger === "scheduled").every((e) => Date.parse(e.createdAt) >= cutoff));
  assert.equal(kept.filter((e) => e.trigger === "scheduled").length, scheduled.filter((e) => Date.parse(e.createdAt) >= cutoff).length,
    "every scheduled snapshot inside the window survives");
  assert.deepEqual(kept.filter((e) => e.trigger !== "scheduled").map((e) => e.id), safety.slice(-20).map((e) => e.id),
    "the newest 20 safety snapshots are kept");

  // Hard cap smaller than what retention allows: oldest safety first, never an in-window scheduled snapshot.
  const small = [entry(0, "scheduled", 1), entry(HOUR, "shutdown", 2), entry(2 * HOUR, "scheduled", 3), entry(3 * HOUR, "before-restore", 4), entry(4 * HOUR, "scheduled", 5)];
  const capped = snapshotsToPrune(small, { ...policy, maxSnapshots: 3, now: new Date(START + 5 * HOUR) });
  assert.deepEqual(capped, [small[1].id, small[3].id]);
  const tight = snapshotsToPrune(small, { ...policy, maxSnapshots: 1, now: new Date(START + 5 * HOUR) });
  assert.deepEqual(tight, [small[1].id, small[3].id], "scheduled snapshots inside the window are never pruned, even over the cap");
  // The snapshot that was just written is never pruned (restore and revert return its id).
  const keepNewest = snapshotsToPrune(small, { ...policy, maxSnapshots: 3, maxSafetySnapshots: 1, now: new Date(START + 5 * HOUR), keep: small[1].id });
  assert.deepEqual(keepNewest, [small[3].id]);
});

// ---------- integration: real store, real files, injected clock ----------

test("#80 integration: 200 edits plus hourly scheduled snapshots keep every scheduled snapshot inside the window", { timeout: 120000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const now = clock();
  const backups = createBackups({ dir, store: temp.store, now });
  const scheduledIds = [];
  for (let i = 0; i < 200; i++) {
    await temp.store.upsertPatient({ name: `Pet ${i}`, species: "cat" }, { source: "test", sessionId: "s" });
    if (i % 5 === 4) {
      scheduledIds.push(await backups.snapshot("scheduled"));
      now.advance(HOUR);
    }
  }
  const listed = await backups.listSnapshots();
  assert.equal(listed.filter((s) => s.trigger === "before-change").length, 0, "edits no longer write before-change snapshots");
  assert.deepEqual(listed.filter((s) => s.trigger === "scheduled").map((s) => s.id), scheduledIds, "all 40 scheduled snapshots survive");
  assert.equal((await snapshotFiles(dir)).length, 40);
  assert.equal(listed.at(-1).patients, 200);
});

test("#80 integration: age-based pruning follows the injected clock and keeps the newest safety snapshots", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const now = clock();
  const backups = createBackups({ dir, store: temp.store, now, retentionDays: 2, maxSafetySnapshots: 3 });
  const edit = (i) => temp.store.upsertPatient({ name: `Pet ${i}`, species: "dog" }, { source: "test", sessionId: "s" });

  await edit(0);
  const old = await backups.snapshot("scheduled");
  now.advance(DAY);
  await edit(1);
  const recent = await backups.snapshot("scheduled");
  const safety = [];
  for (let i = 0; i < 5; i++) {
    await edit(10 + i);
    safety.push(await backups.snapshot(i % 2 ? "before-restore" : "before-revert"));
    now.advance(1000);
  }
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [old, recent, ...safety.slice(-3)]);

  now.advance(DAY + 1);
  await edit(20);
  const latest = await backups.snapshot("scheduled");
  const ids = (await backups.listSnapshots()).map((s) => s.id);
  assert.deepEqual(ids, [recent, ...safety.slice(-3), latest], "the scheduled snapshot older than 2 days is pruned");
  assert.deepEqual((await snapshotFiles(dir)).map((n) => n.slice("snapshot-".length, -".json".length)).sort(), ids);
});

test("#80 integration: listSnapshots reads only the index while it is valid and rebuilds it after deletion or corruption", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Miso", species: "cat" }] });
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const now = clock();
  const backups = createBackups({ dir, store: temp.store, now });
  const first = await backups.snapshot("scheduled");
  now.advance(1000);
  await temp.store.upsertVisit({ patientId: "p-0001", diagnosis: "checkup" }, { source: "test", sessionId: "s" });
  const second = await backups.snapshot("before-restore");
  const indexPath = path.join(dir, "index.json");
  const expected = [
    { id: first, trigger: "scheduled", patients: 1, visits: 0 },
    { id: second, trigger: "before-restore", patients: 1, visits: 1 },
  ];
  const shape = (list) => list.map(({ id, trigger, patients, visits }) => ({ id, trigger, patients, visits }));
  const index = JSON.parse(await readFile(indexPath, "utf8"));
  assert.deepEqual(shape(index), expected, "every write updates the sidecar index");
  assert.ok(index.every((e) => typeof e.createdAt === "string"));

  const readFileSpy = mock.method(fsPromises, "readFile");
  t.after(() => readFileSpy.mock.restore());
  assert.deepEqual(shape(await backups.listSnapshots()), expected);
  const readPaths = readFileSpy.mock.calls.map((call) => String(call.arguments[0]));
  assert.deepEqual(readPaths.filter((p) => path.basename(p).startsWith("snapshot-")), [], "no snapshot body is read");
  assert.ok(readPaths.some((p) => p === indexPath), "the index is read");

  readFileSpy.mock.resetCalls();
  await rm(indexPath);
  assert.deepEqual(shape(await backups.listSnapshots()), expected, "a missing index is rebuilt");
  assert.equal(readFileSpy.mock.calls.filter((c) => path.basename(String(c.arguments[0])).startsWith("snapshot-")).length, 2);
  assert.deepEqual(shape(JSON.parse(await readFile(indexPath, "utf8"))), expected, "the rebuilt index is written back");

  for (const corrupt of ["{not json", JSON.stringify({ snapshots: "x" }), JSON.stringify([{ id: "../../escape", trigger: "scheduled" }])]) {
    await writeFile(indexPath, corrupt);
    assert.deepEqual(shape(await backups.listSnapshots()), expected, `corrupt index rebuilt: ${corrupt}`);
  }
  // An index that disagrees with the files on disk (a snapshot deleted by hand) is rebuilt too.
  await rm(path.join(dir, `snapshot-${first}.json`));
  assert.deepEqual(shape(await backups.listSnapshots()), expected.slice(1));
  readFileSpy.mock.resetCalls();
  await backups.listSnapshots();
  assert.equal(readFileSpy.mock.calls.filter((c) => path.basename(String(c.arguments[0])).startsWith("snapshot-")).length, 0);
});

test("#80 integration: store edits and check-in assignment take no before-change snapshot; restore and revert keep their safety snapshots", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Before", species: "cat" }] });
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const restorePoint = await temp.store.snapshot();
  await temp.store.upsertPatient({ id: "p-0001", name: "After" }, { source: "test", sessionId: "s" });
  await temp.store.assignOpenVisit({ patientId: "p-0001", veterinarianId: "vet-a", assignedVeterinarian: "Dr. A Example", reasonForVisit: "Limp" }, { source: "ui", sessionId: "s" });
  // The recovery CLI's view: a backups module over the same authority and directory.
  const backups = createBackups({ dir, store: temp.store });
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.trigger), ["scheduled"]);

  const restoreSafety = await backups.restoreSnapshot(restorePoint, {});
  const change = (await backups.listChanges()).find((c) => c.after?.name === "After");
  await temp.store.upsertPatient({ id: "p-0001", name: "Again" }, { source: "test", sessionId: "s" });
  const revertSafety = await backups.revertChange(change.id, { force: true });
  const listed = await backups.listSnapshots();
  assert.deepEqual(listed.map((s) => [s.id, s.trigger]), [[restorePoint, "scheduled"], [restoreSafety, "before-restore"], [revertSafety, "before-revert"]]);
  assert.equal(JSON.parse(await readFile(path.join(dir, `snapshot-${restoreSafety}.json`), "utf8")).patients[0].name, "After");
});

// ---------- end to end: the recovery CLI and server startup ----------

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function run(args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (c) => { stdout += c; });
  child.stderr.setEncoding("utf8").on("data", (c) => { stderr += c; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
  return once(child, "close").then(([status]) => { clearTimeout(timer); return { status, stdout, stderr }; });
}

test("#80 end-to-end: after 105 edits the recovery CLI still lists the morning's scheduled snapshot", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Miso", species: "cat" }] });
  t.after(() => temp.close());
  const morning = await temp.store.snapshot();
  for (let i = 0; i < 105; i++) await temp.store.upsertPatient({ id: "p-0001", notes: `edit ${i}` }, { source: "test", sessionId: "s" });
  const evening = await temp.store.snapshot();
  await temp.store.close();
  const dataDir = path.dirname(temp.patientsPath);

  const listed = await run([path.join(ROOT, "scripts/restore.js"), "--data-dir", dataDir, "list-snapshots"]);
  assert.equal(listed.status, 0, listed.stderr);
  const lines = listed.stdout.trim().split("\n");
  assert.equal(lines.length, 2, listed.stdout);
  assert.match(lines[0], new RegExp(`^${morning}  \\S+  scheduled  1 patients, 0 visits$`));
  assert.match(lines[1], new RegExp(`^${evening}  \\S+  scheduled  1 patients, 0 visits$`));

  const restored = await run([path.join(ROOT, "scripts/restore.js"), "--data-dir", dataDir, "restore", morning]);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(JSON.parse(await readFile(temp.patientsPath, "utf8"))[0].notes, undefined, "restored to the morning state");
  const after = await run([path.join(ROOT, "scripts/restore.js"), "--data-dir", dataDir, "list-snapshots"]);
  assert.match(after.stdout.trim().split("\n").at(-1), /  before-restore  1 patients, 0 visits$/);
});

test("#80 end-to-end: an invalid backup retention value stops server startup and the recovery CLI", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dataDir = path.dirname(temp.patientsPath);
  for (const [name, value] of [["BACKUP_RETENTION_DAYS", "0"], ["BACKUP_RETENTION_DAYS", "thirty"], ["BACKUP_MAX_SAFETY_SNAPSHOTS", "-2"], ["BACKUP_MAX_SNAPSHOTS", "1.5"]]) {
    const server = await run([path.join(ROOT, "server.js")], { VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(await freePort()), [name]: value });
    assert.notEqual(server.status, 0, `${name}=${value} must stop startup`);
    assert.match(server.stderr, new RegExp(`${name} must be a positive integer`));
    assert.doesNotMatch(server.stdout, /running at/);
    const cli = await run([path.join(ROOT, "scripts/restore.js"), "--data-dir", dataDir, "list-snapshots"], { [name]: value });
    assert.notEqual(cli.status, 0);
    assert.match(cli.stderr, new RegExp(`${name} must be a positive integer`));
  }
});

// ---------- shutdown snapshots are safety snapshots (coordinator-approved store.js/server.js edits) ----------

test("#80 integration: a shutdown snapshot keeps its trigger and is pruned by count as a safety snapshot, not by age", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const edit = (i) => temp.store.upsertPatient({ name: `Pet ${i}`, species: "cat" }, { source: "test", sessionId: "s" });
  await edit(0);
  const scheduled = await temp.store.snapshot();
  await edit(1);
  const firstShutdown = await temp.store.snapshot("shutdown");
  await edit(2);
  const secondShutdown = await temp.store.snapshot("shutdown");
  assert.deepEqual((await createBackups({ dir, store: temp.store }).listSnapshots()).map((s) => s.trigger), ["scheduled", "shutdown", "shutdown"],
    "store.snapshot() still defaults to scheduled and passes other triggers through");

  // Ten days later with a one-day window: the old scheduled snapshot ages out, the shutdown ones do not.
  const now = clock(Date.now() + 10 * DAY);
  const later = createBackups({ dir, store: temp.store, now, retentionDays: 1, maxSafetySnapshots: 2 });
  await edit(3);
  const fresh = await later.snapshot("scheduled");
  assert.deepEqual((await later.listSnapshots()).map((s) => s.id), [firstShutdown, secondShutdown, fresh]);
  assert.ok(!(await snapshotFiles(dir)).includes(`snapshot-${scheduled}.json`));

  // Only the safety count removes them: the oldest shutdown snapshot goes first.
  const tighter = createBackups({ dir, store: temp.store, now, retentionDays: 1, maxSafetySnapshots: 1 });
  await edit(4);
  const newest = await tighter.snapshot("scheduled");
  assert.deepEqual((await tighter.listSnapshots()).map((s) => s.id), [secondShutdown, fresh, newest]);
});

test("#80 end-to-end: stopping the server writes a snapshot with trigger shutdown", { timeout: 60000 }, async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-0001", name: "Miso", species: "cat" }] });
  t.after(() => temp.close());
  await temp.store.close();
  const dataDir = path.dirname(temp.patientsPath);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, VET_DATA_DIR: dataDir, HOST: "127.0.0.1", PORT: String(await freePort()) };
  const child = spawn(process.execPath, [path.join(ROOT, "server.js")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (c) => { output += c; });
  child.stderr.on("data", (c) => { output += c; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start: ${output}`)), 15000);
    child.stdout.on("data", () => { if (output.includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${output}`)); });
  });
  child.kill("SIGTERM");
  const [code] = await once(child, "exit");
  assert.equal(code, 0, output);
  const listed = await run([path.join(ROOT, "scripts/restore.js"), "--data-dir", dataDir, "list-snapshots"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout.trim(), /^\S+  \S+  shutdown  1 patients, 0 visits$/);
});

test("#80 integration: a prune that failed is retried on the next snapshot, and stray files are never touched", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const now = clock();
  const backups = createBackups({ dir, store: temp.store, now, maxSafetySnapshots: 1 });
  const edit = (i) => temp.store.upsertPatient({ name: `Pet ${i}`, species: "cat" }, { source: "test", sessionId: "s" });
  await edit(0);
  const first = await backups.snapshot("shutdown");
  const stray = path.join(dir, "snapshot-manual-copy.json");
  await writeFile(stray, "not json");
  const failing = mock.method(fsPromises, "rm", async () => { throw Object.assign(new Error("synthetic"), { code: "EBUSY" }); });
  const logged = mock.method(console, "error", () => {});
  now.advance(1000);
  await edit(1);
  const second = await backups.snapshot("before-revert");
  failing.mock.restore();
  logged.mock.restore();
  assert.ok(second, "the committed snapshot is reported despite the failed delete");
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments[0]), ["backup: snapshot prune deferred (EBUSY)"]);
  assert.ok((await snapshotFiles(dir)).includes(`snapshot-${first}.json`), "the delete really failed");

  now.advance(1000);
  await edit(2);
  const third = await backups.snapshot("before-restore");
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [third]);
  assert.deepEqual((await snapshotFiles(dir)).sort(), [`snapshot-${third}.json`, "snapshot-manual-copy.json"].sort(),
    "the earlier prune is retried; the stray file is left alone");
  assert.equal(await readFile(stray, "utf8"), "not json");
});

test("#80 integration: a permission error is checked again later; only invalid content is quarantined, and a fixed file is re-checked", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  await mkdir(dir, { recursive: true });
  const lockedId = "2026-11-30T00-00-00.000Z-abcdef";
  const brokenId = "2026-11-30T00-00-01.000Z-abcdef";
  const locked = path.join(dir, `snapshot-${lockedId}.json`);
  const broken = path.join(dir, `snapshot-${brokenId}.json`);
  const body = (id, createdAt) => JSON.stringify({ id, createdAt, trigger: "scheduled", patients: [], visits: [] });
  await writeFile(locked, body(lockedId, "2026-11-30T00:00:00.000Z"));
  await writeFile(broken, "{ not json");
  await chmod(locked, 0o000);
  t.after(() => chmod(locked, 0o600).catch(() => {}));
  const logs = [];
  const logSpy = mock.method(console, "error", (...args) => { logs.push(args.join(" ")); });
  t.after(() => logSpy.mock.restore());
  const now = clock();
  const backups = createBackups({ dir, store: temp.store, now, retentionDays: 3650, maxSafetySnapshots: 1, maxSnapshots: 1 });
  await temp.store.upsertPatient({ name: "Pet", species: "cat" }, { source: "test", sessionId: "s" });
  const fresh = await backups.snapshot("before-revert");
  assert.ok(fresh);
  const index = JSON.parse(await readFile(path.join(dir, "index.json"), "utf8"));
  assert.deepEqual(index.map((e) => [e.id, e.trigger]), [[brokenId, "quarantined"], [fresh, "before-revert"]],
    "invalid JSON is quarantined; the permission error is left out, not quarantined");
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [fresh]);
  const files = await snapshotFiles(dir);
  assert.ok(files.includes(`snapshot-${lockedId}.json`) && files.includes(`snapshot-${brokenId}.json`), "neither file is pruned");
  assert.ok(logs.some((l) => /1 invalid snapshot file\(s\) quarantined/.test(l)));
  assert.ok(logs.some((l) => /1 snapshot file\(s\) could not be read now/.test(l)));
  assert.ok(logs.every((l) => !l.includes(dir) && !l.includes(lockedId) && !l.includes(brokenId)), "logs carry counts only");
  await assert.rejects(backups.restoreSnapshot(brokenId, {}), /Invalid snapshot/, "invalid content is never restored");

  // Once readable again, the next listing picks the file up (it never left the "rebuild" state).
  await chmod(locked, 0o600);
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [lockedId, fresh]);

  // An operator repairs the quarantined file: its size and mtime changed, so it is checked again.
  await writeFile(broken, body(brokenId, "2026-11-30T00:00:01.000Z"));
  assert.deepEqual((await backups.listSnapshots()).map((s) => s.id), [lockedId, brokenId, fresh]);
  logSpy.mock.restore();
});
