import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { createStore } from "../lib/store.js";
import { findUnexpectedWrites, readWriteRecords, unexpectedPostgresDataFiles } from "../scripts/check-storage-writes.js";
import { ADAPTERS } from "./helpers/durableAdapters.js";
import { storePaths, tempDir, throwawayPostgres } from "./helpers/exportFixtures.js";
import { CLINIC, OTHER, failWrites, photoInput, photoPatient, signedInStaff, sqlOf, staff } from "./helpers/patientPhotos.js";

const run = promisify(execFile);
const preload = new URL("./helpers/fsWriteRecorder.js", import.meta.url).href;
const restoreCli = fileURLToPath(new URL("../scripts/restore.js", import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const synthetic = "Synthetic stored photo payload 222";

// The subprocess exercises the production store and the existing filesystem recorder under a separate data directory.
const scenario = `
  import { writeFile } from 'node:fs/promises';
  import { createStore } from './lib/store.js';
  import { configuredAuthority } from './lib/storage/select.js';
  import { storePaths } from './test/helpers/exportFixtures.js';
  import { photoInput, photoPatient, staff } from './test/helpers/patientPhotos.js';
  const [dir, marker, payload] = process.argv.slice(1);
  await writeFile(marker, 'recorder control');
  const store = createStore({ ...storePaths(dir), authority: configuredAuthority() });
  try {
    const { patient, visit } = await photoPatient(store);
    const first = await store.addPhoto(photoInput(patient.id, visit.id, payload), staff);
    const snapshot = await store.snapshot();
    await store.upsertPatient({ id: patient.id, name: 'Updated synthetic patient' }, staff);
    const repeat = await store.snapshot();
    await store.removePhoto(first.id, staff);
    const second = await store.addPhoto(photoInput(patient.id, null, 'another synthetic photo'), staff);
    await store.snapshot();
    console.log(JSON.stringify({ first, second, snapshot, repeat }));
  } finally { await store.close(); }
`;

for (const [adapter, factory, skip] of ADAPTERS) {
  test(`#222 AC2/AC3/AC5/AC6 E2E (${adapter}): staff storage, hash-only snapshots, CLI restore and filesystem guard`, { skip }, async (t) => {
    const dataDir = await tempDir(t, "photo-222-data-");
    const scratch = await tempDir(t, "photo-222-recorder-");
    const log = path.join(scratch, "writes.ndjson");
    const marker = path.join(scratch, "observed");
    const storage = adapter === "SQLite" ? "sqlite" : "postgres";
    const db = storage === "postgres" ? await throwawayPostgres(t) : null;
    const env = { ...process.env, ...db?.env, ...(db && { VET_PG_SSL: "require" }),
      VET_MODE: "development", VET_STORAGE: storage, VET_CLINIC_ID: CLINIC, VET_DATA_DIR: dataDir, VET_FS_RECORD: log };
    const { stdout } = await run(process.execPath, ["--import", preload, "--input-type=module", "--eval", scenario, dataDir, marker, synthetic], { env });
    const { first, second, snapshot, repeat } = JSON.parse(stdout.trim());
    const store = db ? db.store(dataDir) : createStore(storePaths(dataDir));
    try {
      assert.equal(await store.readPhoto(first.id, staff), null);
      assert.ok(await store.readPhoto(second.id, staff));
      for (const id of [snapshot, repeat]) {
        const body = await store.authority.read((t) => t.getSnapshot(id));
        const content = gunzipSync(body.body).toString("utf8");
        assert.deepEqual(JSON.parse(content).photos, [first]);
        assert.ok(content.includes(first.mainHash) && content.includes(first.thumbnailHash));
        assert.ok(!content.includes(synthetic) && !content.includes(Buffer.from(synthetic).toString("base64")));
        assert.deepEqual((await store.backups.readSnapshot(id)).photos, [first]);
      }
      const restored = await run(process.execPath, ["--import", preload, restoreCli, "--data-dir", dataDir, "restore", snapshot], { env });
      assert.match(restored.stdout, /Restored snapshot/);
      const result = await store.readPhoto(first.id, staff);
      assert.deepEqual(result.attachment, first);
      assert.deepEqual(result.main.bytes, Buffer.from(`${synthetic} main`));
      assert.deepEqual(result.thumbnail.bytes, Buffer.from(`${synthetic} thumb`));
      assert.equal(await store.readPhoto(second.id, staff), null);
      await assert.rejects(store.readPhoto(first.id, signedInStaff(OTHER)), { code: "PHOTO_CLINIC_FORBIDDEN" });
      const exported = await run(process.execPath, [restoreCli, "--data-dir", dataDir, "export-events"], { env });
      const history = exported.stdout.trim().split("\n").map(JSON.parse);
      const addition = history.find(({ eventId }) => eventId === first.addedEventId);
      const removal = history.find(({ action }) => action === "photo.remove");
      assert.equal(addition.actor.id, first.addedBy);
      assert.equal(addition.timestamp, first.addedAt);
      assert.equal(removal.causationId, addition.eventId);
      assert.equal(history.at(-1).action, "storage.restore");
      assert.equal(history.at(-1).metadata.updatedCount, 2);
      for (const value of [first.id, first.mainHash, first.thumbnailHash, synthetic]) assert.ok(!exported.stdout.includes(value));
      await store.backups.restoreSnapshot(repeat, staff);
      assert.deepEqual((await store.readPhoto(first.id, staff)).main.bytes, result.main.bytes);
    } finally { await store.close(); }

    const records = await readWriteRecords(log);
    assert.ok(records.some(({ path: name }) => name === marker), "observed a known write from the photo subprocess");
    assert.deepEqual(findUnexpectedWrites(records, { storage, dataDir }), []);
    if (db) assert.deepEqual(await unexpectedPostgresDataFiles(dataDir), []);
    else assert.deepEqual((await readdir(dataDir, { recursive: true })).sort(), [".storage-authority", "backups", "backups/changes.jsonl", "vetscribe.sqlite"]);
  });

  test(`#222 AC5 E2E (${adapter}): duplicate, forged, missing and corrupt photo refs leave recovery state untouched`, { skip }, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    const { patient } = await photoPatient(store);
    const attachment = await store.addPhoto(photoInput(patient.id, null), staff);
    const snapshotId = await store.snapshot();
    const row = await store.authority.read((tx) => tx.getSnapshot(snapshotId));
    const tamper = async (suffix, edit) => {
      const content = JSON.parse(gunzipSync(row.body));
      edit(content);
      const id = `2026-01-01T00-00-00.000Z-${suffix}`;
      const body = gzipSync(JSON.stringify(content));
      await store.authority.write((tx) => tx.insertSnapshot({ ...row, id, sha256: sha256(body), body }));
      return id;
    };
    const duplicate = await tamper("000001", (content) => content.photos.push(attachment));
    const forged = await tamper("000002", (content) => { content.photos[0].thumbnailHash = attachment.mainHash; });
    const wrongClinic = await tamper("000003", (content) => { content.clinicId = OTHER; });
    await store.upsertPatient({ id: patient.id, name: "Unrestored synthetic patient" }, staff);
    const assertUnchanged = async (id, code) => {
      const before = await store.readState();
      const snapshots = await store.backups.listSnapshots();
      const events = await store.listAuditEvents();
      const refs = await store.authority.read((tx) => tx.listPhotoAttachments(CLINIC));
      await assert.rejects(store.backups.restoreSnapshot(id, staff), { code });
      assert.deepEqual(await store.readState(), before);
      assert.deepEqual(await store.backups.listSnapshots(), snapshots);
      assert.deepEqual(await store.listAuditEvents(), events);
      assert.deepEqual(await store.authority.read((tx) => tx.listPhotoAttachments(CLINIC)), refs);
    };
    await assertUnchanged(duplicate, "PHOTO_INTEGRITY");
    await assertUnchanged(forged, "PHOTO_INTEGRITY");
    await assertUnchanged(wrongClinic, "RECOVERY_CLINIC_MISMATCH");
    const legacy = await tamper("000004", (content) => { delete content.photos; });
    await store.backups.restoreSnapshot(legacy, staff);
    assert.deepEqual((await store.readPhoto(attachment.id, staff)).attachment, attachment);
    const empty = await tamper("000005", (content) => { content.photos = []; });
    await store.backups.restoreSnapshot(empty, staff);
    assert.equal(await store.readPhoto(attachment.id, staff), null);
    const repairAudit = await failWrites(fixture, "audit_events", "NEW.action = 'storage.restore'");
    await assertUnchanged(snapshotId, "STORAGE_WRITE_FAILED");
    await repairAudit();
    await store.backups.restoreSnapshot(snapshotId, staff);
    assert.deepEqual((await store.readPhoto(attachment.id, staff)).attachment, attachment);

    // Privileged corruption bypasses the app's immutability protections to exercise read and restore verification.
    if (fixture.owner) {
      await sqlOf(fixture, `UPDATE photo_blobs SET bytes = decode(repeat('00', size), 'hex') WHERE sha256 = '${attachment.mainHash}'`);
    } else {
      await sqlOf(fixture, "DROP TRIGGER photo_blobs_no_update");
      await sqlOf(fixture, `UPDATE photo_blobs SET bytes = zeroblob(size) WHERE sha256 = '${attachment.mainHash}'`);
    }
    await assert.rejects(store.readPhoto(attachment.id, staff), { code: "PHOTO_INTEGRITY" });
    await store.removePhoto(attachment.id, staff);
    await assertUnchanged(snapshotId, "PHOTO_INTEGRITY");

    if (fixture.owner) {
      await sqlOf(fixture, "ALTER TABLE photo_attachments DROP CONSTRAINT photo_attachments_clinic_id_main_hash_fkey");
      await sqlOf(fixture, `DELETE FROM photo_blobs WHERE sha256 = '${attachment.mainHash}'`);
    } else {
      const probe = new DatabaseSync(fixture.authority.file, { enableForeignKeyConstraints: false });
      try {
        probe.exec("DROP TRIGGER photo_blobs_no_delete");
        probe.prepare("DELETE FROM photo_blobs WHERE sha256 = ?").run(attachment.mainHash);
      } finally { probe.close(); }
    }
    await assertUnchanged(snapshotId, "PHOTO_INTEGRITY");
  });
}
