import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import test from "node:test";
import { createStore } from "../lib/store.js";
import { normalizePhotoVariant } from "../lib/storage/patientPhotos.js";
import { migrateSqliteToPg } from "../scripts/migrate-sqlite-to-pg.js";
import { ADAPTERS, PG_SKIP } from "./helpers/durableAdapters.js";
import { CLINIC, OTHER, failWrites, photoInput, photoPatient, signedInStaff, sqlOf, staff } from "./helpers/patientPhotos.js";
import { postgresFactory } from "./storage-contract/postgresFactory.js";
import { sqliteFactory } from "./storage-contract/sqliteFactory.js";

const over = (fixture, authority) => createStore({
  patientsPath: path.join(fixture.directory, "patients.json"), visitsPath: path.join(fixture.directory, "visits.json"), authority,
});
const rowCount = async (fixture, table) => Number((await sqlOf(fixture, `SELECT count(*) AS n FROM ${table}`))[0].n);
const events = async (store) => (await store.listAuditEvents()).filter(({ action }) => action.startsWith("photo."));

for (const [adapter, factory, skip] of ADAPTERS) {
  test(`#222 AC1–AC4/AC6 integration (${adapter}): concurrent writers coalesce blobs and isolate records by clinic`, { skip }, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    const otherAuthority = fixture.make();
    t.after(() => otherAuthority.close());
    const replica = over(fixture, otherAuthority);
    const south = (await factory(t)).makeStore();
    const { patient, visit } = await photoPatient(store);
    const southRecords = await photoPatient(south, OTHER);
    const input = photoInput(patient.id, visit.id);
    const [first, second] = await Promise.all([store.addPhoto(input, staff), replica.addPhoto(input, staff)]);
    assert.notEqual(first.id, second.id);
    assert.equal(first.mainHash, second.mainHash);
    assert.equal(first.thumbnailHash, second.thumbnailHash);
    assert.equal(await rowCount(fixture, "photo_blobs"), 2);
    assert.equal(await rowCount(fixture, "active_photo_attachments"), 2);
    assert.deepEqual((await replica.readPhoto(first.id, staff)).main.bytes, input.main.bytes);
    assert.equal((await south.addPhoto({ ...input, patientId: southRecords.patient.id, visitId: southRecords.visit.id }, signedInStaff(OTHER))).mainHash, first.mainHash);
    assert.equal(await south.readPhoto(first.id, signedInStaff(OTHER)), null);
    assert.equal(await south.removePhoto(first.id, signedInStaff(OTHER)), false);
    await assert.rejects(store.readPhoto(first.id, signedInStaff(OTHER)), { code: "PHOTO_CLINIC_FORBIDDEN" });
    await assert.rejects(store.removePhoto(first.id, signedInStaff(OTHER)), { code: "PHOTO_CLINIC_FORBIDDEN" });
    await assert.rejects(store.addPhoto(input), { code: "PHOTO_CLINIC_FORBIDDEN" });
    await assert.rejects(store.bindClinic(OTHER), /does not match/);
    const anotherPatient = await store.upsertPatient({ name: "Another synthetic patient", species: "dog" }, staff);
    await assert.rejects(store.addPhoto({ ...input, patientId: anotherPatient.id }, staff), { code: "PHOTO_NOT_FOUND" });
    await assert.rejects(store.upsertVisit({ id: visit.id, patientId: anotherPatient.id }, staff), { code: "PHOTO_LINK_CONFLICT" });
    await assert.rejects(store.addPhoto({ ...input, main: { ...input.main, width: 7 } }, staff), { code: "PHOTO_BLOB_CONFLICT" });
    assert.equal(await rowCount(fixture, "photo_attachments"), 2);
    await assert.rejects(sqlOf(fixture, "UPDATE photo_blobs SET width = 7", { app: true }), /immutable|permission denied/);
    await assert.rejects(sqlOf(fixture, "DELETE FROM photo_blobs", { app: true }), /immutable|permission denied/);
    await assert.rejects(sqlOf(fixture, "UPDATE photo_attachments SET added_by = 'other'", { app: true }), /immutable|permission denied/);
    await assert.rejects(fixture.authority.write((tx) => tx.setPhotoAttachmentActive(OTHER, first.id, true)),
      (error) => /foreign key/i.test(error.cause?.message ?? error.message));

    await fixture.authority.write(async (tx) => {
      assert.equal(await tx.getPhotoBlob(OTHER, first.mainHash), null);
      assert.equal(await tx.getPhotoAttachment(OTHER, first.id), null);
      assert.equal(await tx.insertPhotoBlob(OTHER, normalizePhotoVariant(input.main, "main")), true);
      await tx.setPhotoAttachmentActive(OTHER, first.id, false);
    });
    assert.equal(await rowCount(fixture, "photo_blobs"), 3, "same hash is stored independently across clinics");
    assert.deepEqual((await store.readPhoto(first.id, staff)).attachment, first);
    assert.equal(await replica.removePhoto(first.id, staff), true);
    assert.equal(await store.readPhoto(first.id, staff), null);
    assert.deepEqual((await store.readPhoto(second.id, staff)).main.bytes, input.main.bytes);
    assert.equal(await rowCount(fixture, "photo_blobs"), 3);
    const removal = (await events(store)).find(({ action }) => action === "photo.remove");
    assert.equal(removal.causationId, first.addedEventId);
    assert.deepEqual(removal.target, { type: "visit", id: visit.id });
    assert.equal(removal.actor.id, staff.actor.id);
    assert.doesNotMatch(JSON.stringify(await events(store)), new RegExp(`${first.id}|${first.mainHash}|${first.thumbnailHash}`));

    await store.close();
    const reopened = fixture.make();
    t.after(() => reopened.close());
    assert.deepEqual((await over(fixture, reopened).readPhoto(second.id, staff)).thumbnail.bytes, input.thumbnail.bytes);
  });

  test(`#222 AC3/AC4/AC6 integration (${adapter}): audit and metadata errors roll back and request retries commit once`, { skip }, async (t) => {
    const fixture = await factory(t);
    const store = fixture.makeStore();
    const { patient } = await photoPatient(store);
    const input = photoInput(patient.id, null);
    const add = { ...staff, requestId: "synthetic-photo-add" };
    for (const [table, when] of [["audit_events", "NEW.action = 'photo.add'"], ["photo_attachments", "TRUE"]]) {
      const recover = await failWrites(fixture, table, when);
      await assert.rejects(store.addPhoto(input, add));
      assert.equal(await rowCount(fixture, "photo_blobs"), 0);
      assert.equal(await rowCount(fixture, "photo_attachments"), 0);
      assert.equal(await rowCount(fixture, "active_photo_attachments"), 0);
      assert.deepEqual(await events(store), []);
      await recover();
    }
    const attachment = await store.addPhoto(input, add);
    assert.deepEqual(await store.addPhoto(input, add), attachment);
    await assert.rejects(store.addPhoto(photoInput(patient.id, null, "other content"), add), { code: "REQUEST_CONFLICT" });
    const remove = { ...staff, requestId: "synthetic-photo-remove" };
    const recover = await failWrites(fixture, "audit_events", "NEW.action = 'photo.remove'");
    await assert.rejects(store.removePhoto(attachment.id, remove));
    assert.equal((await store.readPhoto(attachment.id, staff)).attachment.id, attachment.id);
    assert.deepEqual((await events(store)).map(({ action }) => action), ["photo.add"]);
    await recover();
    assert.equal(await store.removePhoto(attachment.id, remove), true);
    assert.equal(await store.removePhoto(attachment.id, remove), true);
    assert.equal(await store.readPhoto(attachment.id, staff), null);
    const readded = await store.addPhoto(input, staff);
    assert.notEqual(readded.id, attachment.id);
    assert.equal(await rowCount(fixture, "photo_blobs"), 2);
    assert.equal(await rowCount(fixture, "photo_attachments"), 2);
    assert.equal((await events(store)).length, 3);
  });
}

test("#222 AC1/AC6 SQLite upgrade: opening a pre-photo authority preserves clinical rows and keeps them readable by legacy queries", async (t) => {
  const fixture = await sqliteFactory(t);
  const store = fixture.makeStore();
  const { patient } = await photoPatient(store);
  await store.close();
  const previous = new DatabaseSync(fixture.authority.file);
  try {
    previous.exec("DROP TABLE active_photo_attachments; DROP TABLE photo_attachments; DROP TABLE photo_blobs");
  } finally { previous.close(); }
  const authority = fixture.make();
  const upgraded = over(fixture, authority);
  t.after(() => upgraded.close());
  const input = photoInput(patient.id, null);
  const attachment = await upgraded.addPhoto(input, staff);
  await upgraded.close();
  const priorReader = new DatabaseSync(fixture.authority.file, { readOnly: true });
  try {
    assert.equal(priorReader.prepare("SELECT id FROM records WHERE collection = 'patients'").get().id, patient.id);
  } finally { priorReader.close(); }
  const reopened = over(fixture, fixture.make());
  t.after(() => reopened.close());
  assert.deepEqual((await reopened.readPhoto(attachment.id, staff)).main.bytes, input.main.bytes);
});

test("#222 AC3/AC6 PostgreSQL retries a real serialization failure and preserves rows during SQLite cutover", { skip: PG_SKIP }, async (t) => {
  const source = await sqliteFactory(t);
  const store = source.makeStore();
  const { patient } = await photoPatient(store);
  const input = photoInput(patient.id, null);
  const detached = await store.addPhoto(input, staff);
  const snapshotId = await store.snapshot();
  await store.removePhoto(detached.id, staff);
  await store.close();

  const target = await postgresFactory(t);
  const report = await migrateSqliteToPg({ from: source.authority.file, pool: target.pool, schema: target.schema, batchSize: 1 });
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  for (const table of ["photo_blobs", "photo_attachments", "active_photo_attachments"]) {
    assert.equal(report.tables.find((row) => row.table === table)?.checksum, "match", table);
  }
  const migrated = target.makeStore();
  assert.equal(await migrated.readPhoto(detached.id, staff), null);
  await migrated.backups.restoreSnapshot(snapshotId, staff);
  assert.deepEqual((await migrated.readPhoto(detached.id, staff)).main.bytes, input.main.bytes);

  await sqlOf(target, `CREATE SEQUENCE photo_retry;
    CREATE FUNCTION force_photo_retry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
      IF nextval('photo_retry') = 1 THEN RAISE EXCEPTION 'fixture serialization' USING ERRCODE = '40001'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER force_photo_retry BEFORE INSERT ON photo_attachments FOR EACH ROW EXECUTE FUNCTION force_photo_retry()`);
  const next = photoInput(patient.id, null, "retry payload");
  const added = await migrated.addPhoto(next, { ...staff, requestId: "synthetic-pg-retry" });
  assert.equal(Number((await sqlOf(target, "SELECT last_value FROM photo_retry"))[0].last_value), 2);
  assert.equal((await events(migrated)).filter(({ requestId }) => requestId === "synthetic-pg-retry").length, 1);
  assert.deepEqual((await migrated.readPhoto(added.id, staff)).main.bytes, next.main.bytes);
});
