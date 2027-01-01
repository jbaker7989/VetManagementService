import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { normalizePhotoVariant, verifyPhotoBlob } from "../lib/storage/patientPhotos.js";

const webp = (bytes, metadata = {}) => ({ bytes, mimeType: "image/webp", width: 8, height: 4, ...metadata });

test("#222 AC1/AC4 unit: normalized renditions enforce policy and hash exact, copied bytes", () => {
  const input = Buffer.from("synthetic rendition");
  const sha256 = createHash("sha256").update(input).digest("hex");
  const main = normalizePhotoVariant(webp(input, { sha256 }), "main");
  assert.deepEqual(main, { ...webp(input), size: input.length, sha256 });
  assert.equal(normalizePhotoVariant(webp(input), "thumbnail").sha256, sha256);
  input[0] ^= 1;
  assert.notEqual(normalizePhotoVariant(webp(input), "main").sha256, sha256);
  assert.notDeepEqual(main.bytes, input);
  assert.throws(() => normalizePhotoVariant(webp(input, { sha256 }), "main"), { code: "PHOTO_HASH_MISMATCH" });
  for (const bad of [webp(Buffer.alloc(0)), webp("base64"), webp(input, { size: 1 }), webp(input, { mimeType: "image/png" }), webp(input, { width: 0 }), webp(input, { height: 1.5 })]) {
    assert.throws(() => normalizePhotoVariant(bad, "main"), { code: "PHOTO_INVALID" });
  }
  for (const [kind, maxBytes, maxEdge] of [["main", 4_194_304, 2560], ["thumbnail", 262_144, 320]]) {
    assert.equal(normalizePhotoVariant(webp(Buffer.alloc(maxBytes), { width: maxEdge, height: maxEdge }), kind).size, maxBytes);
    assert.throws(() => normalizePhotoVariant(webp(Buffer.alloc(maxBytes + 1)), kind), { code: "PHOTO_INVALID" });
    assert.throws(() => normalizePhotoVariant(webp(input, { width: maxEdge + 1, height: 1 }), kind), { code: "PHOTO_INVALID" });
  }
});

test("#222 AC4 unit: verification rejects missing content, digest changes and inconsistent metadata", () => {
  const blob = normalizePhotoVariant(webp(Buffer.from("synthetic stored bytes")), "main");
  assert.deepEqual(verifyPhotoBlob(blob, blob.sha256, "main"), blob);
  for (const invalid of [null, { ...blob, width: 2561 }, { ...blob, size: 1 }, { ...blob, bytes: Buffer.alloc(blob.size) }]) {
    assert.throws(() => verifyPhotoBlob(invalid, blob.sha256, "main"), { code: "PHOTO_INTEGRITY" });
  }
});
