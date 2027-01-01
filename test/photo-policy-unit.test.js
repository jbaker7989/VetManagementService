import assert from "node:assert/strict";
import test from "node:test";

test("#221 unit AC1–AC3: require every policy choice and reject unsafe limits or local disk", async () => {
  const { validatePhotoPolicy } = await import("../scripts/check-photo-policy.js");
  const policy = {
    storage: { production: "postgres-bytea", development: "sqlite-blob", localFilesystem: false },
    upload: { body: "single-binary-image", formats: ["jpeg", "png", "webp", "heic"],
      maxBytes: 8_388_608, maxDecodedEdge: 8_000, maxDecodedPixels: 32_000_000 },
    stored: { format: "webp", maxBytes: 2_097_152, maxEdge: 2_000, maxPixels: 4_000_000, quality: 90 },
    thumbnail: { format: "webp", maxBytes: 131_072, maxEdge: 200, maxPixels: 40_000, quality: 80 },
    processing: { reencode: "server", browserTrusted: false, retainMetadata: false, heicOutput: "webp" },
    retention: { clinical: "same-as-visits", archive: "same-as-visits", purge: "disabled" },
    ai: { allowedField: "hasPhoto", sendContent: false, separateDecisionRequired: true },
    deployment: { status: "blocked-pending-owner-approval" },
    growth: {
      typical: { photosPerYear: 5_000, meanPhotoKiB: 600, meanThumbnailKiB: 40 },
      busy: { photosPerYear: 20_000, meanPhotoKiB: 1_200, meanThumbnailKiB: 64 },
      snapshotReferenceBytes: 256, transferMiBPerSecond: 50,
    },
  };

  assert.doesNotThrow(() => validatePhotoPolicy(policy));
  for (const section of Object.keys(policy)) {
    const missingSection = structuredClone(policy);
    delete missingSection[section];
    assert.throws(() => validatePhotoPolicy(missingSection), Error, section);
    for (const key of Object.keys(policy[section])) {
      const incomplete = structuredClone(policy);
      delete incomplete[section][key];
      assert.throws(() => validatePhotoPolicy(incomplete), Error, `${section}.${key}`);
    }
  }
  for (const [section, key, value] of [
    ["storage", "production", "filesystem"],
    ["storage", "development", "local-disk"],
    ["storage", "localFilesystem", true],
    ["upload", "formats", ["jpeg", "png", "webp"]],
    ["upload", "maxBytes", 0],
    ["upload", "maxDecodedPixels", 4_500.5],
    ["upload", "maxDecodedEdge", 1_500],
    ["stored", "maxPixels", 4_000_001],
    ["thumbnail", "maxBytes", policy.stored.maxBytes + 1],
    ["thumbnail", "quality", 101],
    ["processing", "browserTrusted", true],
    ["processing", "retainMetadata", true],
    ["processing", "heicOutput", "heic"],
  ]) {
    const invalid = structuredClone(policy);
    invalid[section][key] = value;
    assert.throws(() => validatePhotoPolicy(invalid), Error, `${section}.${key}=${value}`);
  }
});
