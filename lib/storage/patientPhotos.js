import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { buildAuditEvent, fingerprint, isToken, normalizeActor, validateToken } from "../auditEvents.js";
import { requestConflict, StorageError } from "./errors.js";

// IMG-01: these are the limits on the normalized output, after the upload handler decodes and re-encodes it.
const LIMITS = Object.freeze({ main: { bytes: 4_194_304, edge: 2560 }, thumbnail: { bytes: 262_144, edge: 320 } });
const MIME_TYPE = "image/webp";
const DIGEST = /^[a-f0-9]{64}$/;
const sha256Of = (data) => createHash("sha256").update(data).digest("hex");
const integrityError = () => new StorageError("Photo content or reference failed verification", { code: "PHOTO_INTEGRITY", status: 409 });
const invalid = () => new StorageError("Invalid normalized photo", { code: "PHOTO_INVALID", status: 400 });
const notFound = () => new StorageError("Photo record not found", { code: "PHOTO_NOT_FOUND", status: 404 });
const allowedDimension = (value, limit) => Number.isSafeInteger(value) && value > 0 && value <= limit;

function variantMetadataValid({ size, mimeType, width, height }, kind) {
  const limit = LIMITS[kind];
  return limit && mimeType === MIME_TYPE && allowedDimension(size, limit.bytes) &&
    allowedDimension(width, limit.edge) && allowedDimension(height, limit.edge);
}

export function normalizePhotoVariant(variant, kind) {
  const { bytes, mimeType, width, height, sha256: expected, size = bytes?.byteLength } = variant ?? {};
  const metadata = { size, mimeType, width, height };
  if (!(bytes instanceof Uint8Array) || size !== bytes.byteLength || !variantMetadataValid(metadata, kind)) throw invalid();
  const copy = Buffer.from(bytes);
  const sha256 = sha256Of(copy);
  if (expected !== undefined && expected !== sha256) {
    throw new StorageError("Photo hash does not match the supplied bytes", { code: "PHOTO_HASH_MISMATCH", status: 400 });
  }
  return { ...metadata, bytes: copy, sha256 };
}

export function verifyPhotoBlob(blob, sha256, kind) {
  if (!blob || typeof sha256 !== "string" || !DIGEST.test(sha256) || blob.sha256 !== sha256 ||
    !variantMetadataValid(blob, kind) || !(blob.bytes instanceof Uint8Array) || blob.bytes.byteLength !== blob.size ||
    sha256Of(blob.bytes) !== sha256) throw integrityError();
  return blob;
}

export const photoBlobOf = (row) => ({
  sha256: row.sha256, size: row.size, mimeType: row.mime_type, width: row.width, height: row.height, bytes: Buffer.from(row.bytes),
});

// The snapshot records the same immutable attachment metadata as the authority. Its enclosing clinic scopes all IDs.
export const photoAttachmentOf = (row) => ({
  id: row.id, patientId: row.patient_id, visitId: row.visit_id, mainHash: row.main_hash, thumbnailHash: row.thumbnail_hash,
  addedBy: row.added_by, addedAt: row.added_at, addedEventId: row.added_event_id,
});

const blobMetadata = ({ bytes: _bytes, ...metadata }) => metadata;
const targetOf = (photo) => photo.visitId ? { type: "visit", id: photo.visitId } : { type: "patient", id: photo.patientId };

async function putPhotoBlob(t, clinicId, photo) {
  if (await t.insertPhotoBlob(clinicId, photo)) return;
  // An existing blob may have been stored as a main rendition. Its metadata must match the already-validated input.
  const stored = verifyPhotoBlob(await t.getPhotoBlob(clinicId, photo.sha256), photo.sha256, "main");
  if (!isDeepStrictEqual(blobMetadata(stored), blobMetadata(photo)) || !stored.bytes.equals(photo.bytes)) {
    throw new StorageError("Photo hash already has different stored content or metadata", { code: "PHOTO_BLOB_CONFLICT", status: 409 });
  }
}

async function attachedToCurrentRecord(t, { patientId, visitId }) {
  return Boolean(await t.getRecord("patients", patientId)) &&
    (visitId === null || (await t.getRecord("visits", visitId))?.patientId === patientId);
}

export function createPatientPhotos({ authority, boundClinic, hooks }) {
  async function staffOf(t, context) {
    const actor = normalizeActor(context.actor);
    if (actor.type !== "staff" || !actor.id || !actor.clinicId || actor.clinicId !== await boundClinic(t)) {
      throw new StorageError("Clinic staff access is required", { code: "PHOTO_CLINIC_FORBIDDEN", status: 403 });
    }
    return actor;
  }

  async function addPhoto({ patientId, visitId = null, main, thumbnail } = {}, context = {}) {
    validateToken(patientId, "patient id");
    if (visitId !== null) validateToken(visitId, "visit id");
    const id = randomUUID();
    const requestId = validateToken(context.requestId ?? randomUUID(), "request id");
    const mainBlob = normalizePhotoVariant(main, "main");
    const thumbnailBlob = normalizePhotoVariant(thumbnail, "thumbnail");
    return await authority.write(async (t) => {
      const actor = await staffOf(t, context);
      const { clinicId } = actor;
      const photo = { id, patientId, visitId, mainHash: mainBlob.sha256, thumbnailHash: thumbnailBlob.sha256 };
      if (!await attachedToCurrentRecord(t, photo)) throw notFound();
      const requestFingerprint = fingerprint({ action: "photo.add", actor, patientId, visitId, main: blobMetadata(mainBlob), thumbnail: blobMetadata(thumbnailBlob) });
      const prior = await t.getRequest(requestId);
      if (prior) {
        if (prior.fingerprint !== requestFingerprint) throw requestConflict();
        return prior.result;
      }
      await putPhotoBlob(t, clinicId, mainBlob);
      await putPhotoBlob(t, clinicId, thumbnailBlob);
      const event = buildAuditEvent({ action: "photo.add", actor, target: targetOf(photo), requestId }, { boundClinicId: clinicId });
      await t.insertEvent(event, requestFingerprint);
      const attachment = { ...photo, addedBy: actor.id, addedAt: event.timestamp, addedEventId: event.eventId };
      await t.insertPhotoAttachment(clinicId, attachment);
      await t.setPhotoAttachmentActive(clinicId, id, true);
      await t.putRequest({ requestId, fingerprint: requestFingerprint, result: attachment, eventId: event.eventId, createdAt: event.timestamp });
      return attachment;
    }, hooks);
  }

  async function readPhoto(id, context = {}) {
    validateToken(id, "photo id");
    return await authority.read(async (t) => {
      const { clinicId } = await staffOf(t, context);
      const attachment = await t.getPhotoAttachment(clinicId, id);
      if (!attachment || !await attachedToCurrentRecord(t, attachment)) return null;
      const main = verifyPhotoBlob(await t.getPhotoBlob(clinicId, attachment.mainHash), attachment.mainHash, "main");
      const thumbnail = verifyPhotoBlob(await t.getPhotoBlob(clinicId, attachment.thumbnailHash), attachment.thumbnailHash, "thumbnail");
      return { attachment, main, thumbnail };
    });
  }

  async function removePhoto(id, context = {}) {
    validateToken(id, "photo id");
    const requestId = validateToken(context.requestId ?? randomUUID(), "request id");
    return await authority.write(async (t) => {
      const actor = await staffOf(t, context);
      const { clinicId } = actor;
      const requestFingerprint = fingerprint({ action: "photo.remove", actor, id });
      const prior = await t.getRequest(requestId);
      if (prior) {
        if (prior.fingerprint !== requestFingerprint) throw requestConflict();
        return prior.result;
      }
      const attachment = await t.getPhotoAttachment(clinicId, id);
      if (!attachment) return false;
      await t.setPhotoAttachmentActive(clinicId, id, false);
      const event = buildAuditEvent({ action: "photo.remove", actor, target: targetOf(attachment), requestId,
        causationId: attachment.addedEventId }, { boundClinicId: clinicId });
      await t.insertEvent(event, requestFingerprint);
      await t.putRequest({ requestId, fingerprint: requestFingerprint, result: true, eventId: event.eventId, createdAt: event.timestamp });
      return true;
    }, hooks);
  }

  return { addPhoto, readPhoto, removePhoto };
}

export function photosWithRecords(photos, { patients, visits }) {
  const patientIds = new Set(patients.map(({ id }) => id));
  const visitPatients = new Map(visits.map(({ id, patientId }) => [id, patientId]));
  return photos.filter((photo) => photo && patientIds.has(photo.patientId) &&
    (photo.visitId === null || visitPatients.get(photo.visitId) === photo.patientId));
}

export async function planPhotoRestore(t, clinicId, before, proposed, references) {
  if (references !== undefined && (!clinicId || !Array.isArray(references))) throw integrityError();
  const candidates = references ?? photosWithRecords(before, proposed);
  const desired = photosWithRecords(candidates, proposed);
  if (desired.length !== candidates.length) throw integrityError();
  const ids = new Set();
  const verified = new Set();
  for (const photo of desired) {
    if (!isToken(photo.id) || ids.has(photo.id)) throw integrityError();
    ids.add(photo.id);
    const existing = await t.getPhotoAttachment(clinicId, photo.id, { includeDetached: true });
    if (!isDeepStrictEqual(photo, existing)) throw integrityError();
    for (const [kind, hash] of [["main", photo.mainHash], ["thumbnail", photo.thumbnailHash]]) {
      const key = `${kind}:${hash}`;
      if (!verified.has(key)) {
        verifyPhotoBlob(await t.getPhotoBlob(clinicId, hash), hash, kind);
        verified.add(key);
      }
    }
  }
  const active = new Set(before.map(({ id }) => id));
  return { attached: [...ids].filter((id) => !active.has(id)), detached: [...active].filter((id) => !ids.has(id)) };
}
