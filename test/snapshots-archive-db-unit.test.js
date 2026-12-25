// #140 DB-07 unit tests (SQLite authority): snapshots, the legacy file import, the fenced lease lock, the database
// archive checkpoint and the alerts outbox. Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { once } from "node:events";
import { gunzipSync } from "node:zlib";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import * as backupsModule from "../lib/backups.js";
import * as checkpointModule from "../lib/archive/checkpoint.js";
import * as alertsModule from "../lib/archive/alerts.js";
import { createTempStore } from "./helpers/app.js";

const START = Date.parse("2026-12-01T08:00:00.000Z");
const clock = (start = START) => { let now = start; const fn = () => new Date(now); fn.advance = (ms) => { now += ms; }; return fn; };
const patient = (name) => ({ name, species: "dog" });
const seeded = (name) => ({ id: `p-${name}`, name, species: "dog" });

async function setup(t, options = {}) {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  const backups = backupsModule.createBackups({ dir, store: temp.store, now: clock(), ...options });
  return { temp, dir, backups, authority: backups.authority };
}

test("#140 unit: a snapshot is a gzip row with a SHA-256 in the snapshots table, and no snapshot file is written", async (t) => {
  const { temp, dir, backups, authority } = await setup(t);
  await temp.store.upsertPatient(patient("p1"));
  const id = await backups.snapshot("scheduled");
  assert.match(id, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{6}$/);
  const row = await authority.read(async (tx) => await tx.getSnapshot(id));
  assert.equal(row.trigger, "scheduled");
  assert.equal(row.patients, 1);
  assert.equal(row.sha256, crypto.createHash("sha256").update(row.body).digest("hex"));
  assert.deepEqual(JSON.parse(gunzipSync(row.body)).patients.map((p) => p.name), ["p1"]);
  const files = await readdir(dir).catch(() => []);
  assert.deepEqual(files.filter((name) => name.startsWith("snapshot-") || name === "index.json"), [], "no snapshot files or index");
  assert.deepEqual((await backups.listSnapshots()).map((s) => [s.id, s.trigger, s.patients, s.visits]), [[id, "scheduled", 1, 0]]);
  assert.deepEqual((await backups.readSnapshot(id)).patients.map((p) => p.name), ["p1"]);
  assert.equal(await backups.snapshot("scheduled"), null, "nothing changed since the last snapshot");
});

test("#140 unit: a tampered body is quarantined: never listed, restored or pruned", async (t) => {
  const { temp, backups, authority } = await setup(t, { maxSafetySnapshots: 1 });
  await temp.store.upsertPatient(patient("p1"));
  const bad = await backups.snapshot("shutdown");
  await authority.write(async (tx) => {
    const row = await tx.getSnapshot(bad);
    await tx.deleteSnapshot(bad);
    await tx.insertSnapshot({ ...row, body: Buffer.from("not gzip") });
  });
  await assert.rejects(backups.readSnapshot(bad), /Invalid snapshot/);
  assert.deepEqual(await backups.listSnapshots(), [], "quarantined rows are not listed");
  await assert.rejects(backups.restoreSnapshot(bad), /Invalid snapshot/);
  await temp.store.upsertPatient(patient("p2"));
  await backups.snapshot("shutdown");
  await temp.store.upsertPatient(patient("p3"));
  await backups.snapshot("shutdown");
  const rows = await authority.read(async (tx) => await tx.listSnapshots());
  assert.ok(rows.some((r) => r.id === bad && r.quarantined), "the quarantined row is never pruned");
  assert.equal(rows.filter((r) => !r.quarantined).length, 1, "safety snapshots are still pruned by count");
});

test("#140 unit: legacy snapshot files are imported, verified, renamed .imported and never deleted; bad files stay", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  await mkdir(dir, { recursive: true });
  const good = "2026-11-30T08-00-00.000Z-abc123";
  const content = { id: good, createdAt: "2026-11-30T08:00:00.000Z", trigger: "scheduled", patients: [seeded("legacy")], visits: [] };
  await writeFile(path.join(dir, `snapshot-${good}.json`), JSON.stringify(content, null, 2));
  const broken = "2026-11-30T09-00-00.000Z-def456";
  await writeFile(path.join(dir, `snapshot-${broken}.json`), "{ not json");
  await writeFile(path.join(dir, "snapshot-operator-copy.json"), "{}");
  const backups = backupsModule.createBackups({ dir, store: temp.store, now: clock() });
  assert.deepEqual((await backups.listSnapshots()).map((s) => [s.id, s.trigger, s.patients]), [[good, "scheduled", 1]]);
  const names = (await readdir(dir)).sort();
  assert.ok(names.includes(`snapshot-${good}.json.imported`), "imported file renamed, not deleted");
  assert.ok(!names.includes(`snapshot-${good}.json`));
  assert.ok(names.includes(`snapshot-${broken}.json`), "a bad file is left in place");
  assert.ok(names.includes("snapshot-operator-copy.json"), "non-generated names are ignored");
  assert.deepEqual((await backups.readSnapshot(good)).patients.map((p) => p.name), ["legacy"]);
  // A second instance (restart) finds nothing new to import and lists the same row.
  const again = backupsModule.createBackups({ dir, store: temp.store, now: clock() });
  assert.deepEqual((await again.listSnapshots()).map((s) => s.id), [good]);
});

test("#140 unit: a crash between the import insert and the rename is finished by the next import", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const dir = path.join(path.dirname(temp.patientsPath), "backups");
  await mkdir(dir, { recursive: true });
  const id = "2026-11-30T08-00-00.000Z-abc123";
  const file = path.join(dir, `snapshot-${id}.json`);
  const content = { id, createdAt: "2026-11-30T08:00:00.000Z", trigger: "shutdown", patients: [], visits: [] };
  await writeFile(file, JSON.stringify(content));
  const first = backupsModule.createBackups({ dir, store: temp.store });
  await first.listSnapshots();
  // Put the file back, as if the rename had not happened.
  await writeFile(file, JSON.stringify(content));
  const second = backupsModule.createBackups({ dir, store: temp.store });
  assert.deepEqual((await second.listSnapshots()).map((s) => s.id), [id]);
  assert.ok((await readdir(dir)).includes(`snapshot-${id}.json.imported`));
  assert.ok(!(await readdir(dir)).includes(`snapshot-${id}.json`));
});

test("#140 unit: the SQLite lock is a fenced lease, taken over only after it expires", async (t) => {
  const { authority } = await setup(t);
  const first = await authority.acquireLock("archive.north.audit", { ttlMs: 1000 });
  assert.ok(Number.isSafeInteger(first.fence));
  assert.equal(await first.renew(), true, "the holder renews its own lease");
  assert.equal(await authority.acquireLock("archive.north.audit", { ttlMs: 1000 }), null, "held and unexpired");
  // Simulate a holder that stopped heartbeating: its lease expired.
  await authority.write(async (tx) => {
    const lease = await tx.getLease("exclusive-lock", "archive.north.audit");
    await tx.putLease({ ...lease, expiresAt: Date.now() - 1 });
  });
  const second = await authority.acquireLock("archive.north.audit", { ttlMs: 1000 });
  assert.ok(second, "an expired lease can be taken over");
  assert.ok(second.fence > first.fence);
  assert.equal(await first.renew(), false, "the old holder is fenced out");
  assert.equal(first.lost, true);
  await first.release(); // must not release the new holder's lease
  assert.equal(await authority.acquireLock("archive.north.audit", { ttlMs: 1000 }), null);
  await second.release();
  assert.ok(await authority.acquireLock("archive.north.audit", { ttlMs: 1000 }).then((h) => h.release().then(() => true)));
});

test("#140 unit: the database checkpoint keeps state, pending body and lock without files", async (t) => {
  const { authority, temp } = await setup(t);
  const location = checkpointModule.databaseCheckpoints(authority);
  const checkpoint = await checkpointModule.openCheckpoint(location, { clinicId: "north" });
  assert.equal(checkpoint.state.lastSequence, 0);
  await assert.rejects(checkpointModule.openCheckpoint(location, { clinicId: "north" }), (error) => error.code === "ARCHIVE_LOCKED");
  const retained = checkpointModule.checkpointScope(location, "retained", "agent-messages");
  const lane = await checkpointModule.openCheckpoint(retained, { clinicId: "north" });
  await lane.release();
  const body = Buffer.from("exact batch bytes");
  const sha256 = crypto.createHash("sha256").update(body).digest("hex");
  await checkpointModule.writePendingBody(location, "north", body);
  await checkpoint.commit({ ...checkpoint.state, lastSequence: 7 });
  assert.equal((await checkpointModule.readCheckpoint(location, "north")).lastSequence, 7);
  assert.equal((await checkpointModule.readCheckpoint(retained, "north")), null, "scopes are separate");
  assert.equal((await checkpointModule.readPendingBody(location, "north", sha256)).toString(), "exact batch bytes");
  assert.equal(await checkpointModule.readPendingBody(location, "north", "0".repeat(64)), null, "a hash mismatch is no body");
  await checkpointModule.removePendingBody(location, "north");
  assert.equal(await checkpointModule.readPendingBody(location, "north", sha256), null);
  await checkpoint.release();
  const reopened = await checkpointModule.openCheckpoint(location, { clinicId: "north" });
  assert.equal(reopened.state.lastSequence, 7);
  await reopened.release();
  const files = await readdir(path.dirname(temp.patientsPath));
  assert.ok(!files.some((name) => /checkpoint|\.lock|pending-batch/.test(name)), "no checkpoint files");
  await authority.write(async (tx) => { await tx.putArchiveCheckpoint({ scope: "audit", clinicId: "south", state: { format: "other" }, updatedAt: new Date().toISOString() }); });
  await assert.rejects(checkpointModule.readCheckpoint(location, "south"), (error) => error.code === "ARCHIVE_CHECKPOINT_INVALID");
});

test("#140 unit: alerts go to the outbox; the optional webhook delivers pending alerts and records attempts", async (t) => {
  const { authority } = await setup(t);
  const plain = alertsModule.createAlertSink({ authority });
  const result = await plain.emit(alertsModule.buildAlert("archive_backlog", "north", { pendingEvents: 3, secret: "a b c" }));
  assert.deepEqual(result, { outbox: "recorded" });
  let rows = await authority.read(async (tx) => await tx.listAlerts());
  assert.deepEqual(rows.map((r) => [r.alert, r.severity, r.clinicId, r.delivery]), [["archive_backlog", "warning", "north", "none"]]);
  assert.deepEqual(rows[0].details, { pendingEvents: 3 }, "only value-free details");

  const received = [];
  let status = 500;
  const server = http.createServer(async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk;
    received.push(JSON.parse(text).alert);
    res.writeHead(status).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const hooked = alertsModule.createAlertSink({ authority, webhookUrl: `http://127.0.0.1:${server.address().port}/hook` });
  assert.deepEqual(await hooked.emit(alertsModule.buildAlert("archive_source_gap", "north")), { outbox: "recorded", webhook: "failed" });
  rows = await authority.read(async (tx) => await tx.listAlerts({ delivery: "pending" }));
  assert.deepEqual(rows.map((r) => [r.alert, r.attempts]), [["archive_source_gap", 1]]);
  status = 200;
  assert.deepEqual(await hooked.emit(alertsModule.buildAlert("archive_verify_failed", "north")), { outbox: "recorded", webhook: "delivered" });
  rows = await authority.read(async (tx) => await tx.listAlerts());
  assert.deepEqual(rows.map((r) => [r.alert, r.delivery]), [["archive_backlog", "none"], ["archive_source_gap", "delivered"], ["archive_verify_failed", "delivered"]]);
  assert.deepEqual(received, ["archive_source_gap", "archive_source_gap", "archive_verify_failed"], "the earlier pending alert was retried first");

  const down = alertsModule.createAlertSink({ authority: { write: async () => { throw new Error("down"); }, read: async () => { throw new Error("down"); } } });
  assert.deepEqual(await down.emit(alertsModule.buildAlert("archive_backlog", "north")), { outbox: "failed" }, "emitting never throws");
});
