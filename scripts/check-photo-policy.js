// #221 documentation check. Runtime storage and uploads do not read this file.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

class PhotoPolicyError extends Error {}

function requirePolicy(condition, code) {
  if (!condition) throw new PhotoPolicyError(code);
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new PhotoPolicyError("INVALID_POLICY_JSON");
  }
}

const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

export function validatePhotoPolicy(policy) {
  const { storage, upload, stored, thumbnail, processing, retention, ai, deployment, growth } = policy ?? {};
  requirePolicy(isDeepStrictEqual(storage, {
    production: "postgres-bytea", development: "sqlite-blob", localFilesystem: false,
  }), "INVALID_STORAGE_POLICY");
  requirePolicy(upload?.body === "single-binary-image" &&
    isDeepStrictEqual(upload.formats, ["jpeg", "png", "webp", "heic"]) &&
    [upload.maxBytes, upload.maxDecodedEdge, upload.maxDecodedPixels].every(positiveInteger) &&
    upload.maxDecodedPixels <= upload.maxDecodedEdge ** 2, "INVALID_UPLOAD_POLICY");

  for (const image of [stored, thumbnail]) {
    requirePolicy(image?.format === "webp" &&
      [image.maxBytes, image.maxEdge, image.maxPixels, image.quality].every(positiveInteger) &&
      image.maxPixels === image.maxEdge ** 2 && image.quality <= 100, "INVALID_OUTPUT_POLICY");
  }
  requirePolicy(
    thumbnail.maxBytes < stored.maxBytes && stored.maxBytes <= upload.maxBytes &&
    thumbnail.maxEdge < stored.maxEdge && stored.maxEdge < upload.maxDecodedEdge &&
    stored.maxPixels < upload.maxDecodedPixels, "INCONSISTENT_IMAGE_LIMITS",
  );
  requirePolicy(isDeepStrictEqual(processing, {
    reencode: "server", browserTrusted: false, retainMetadata: false, heicOutput: stored.format,
  }), "INVALID_PROCESSING_POLICY");
  requirePolicy(isDeepStrictEqual(retention, {
    clinical: "same-as-visits", archive: "same-as-visits", purge: "disabled",
  }), "INVALID_RETENTION_POLICY");
  requirePolicy(isDeepStrictEqual(ai, {
    allowedField: "hasPhoto", sendContent: false, separateDecisionRequired: true,
  }), "INVALID_AI_POLICY");
  requirePolicy(isDeepStrictEqual(deployment, { status: "blocked-pending-owner-approval" }), "INVALID_DEPLOYMENT_GATE");

  for (const scenario of [growth?.typical, growth?.busy]) {
    requirePolicy([scenario?.photosPerYear, scenario?.meanPhotoKiB, scenario?.meanThumbnailKiB].every(positiveInteger) &&
      scenario.meanPhotoKiB * 1024 <= stored.maxBytes && scenario.meanThumbnailKiB * 1024 <= thumbnail.maxBytes,
    "INVALID_GROWTH_ASSUMPTIONS");
  }
  requirePolicy([growth.snapshotReferenceBytes, growth.transferMiBPerSecond].every(positiveInteger) &&
    growth.busy.photosPerYear > growth.typical.photosPerYear, "INVALID_GROWTH_ASSUMPTIONS");
}

export function checkPhotoPolicy({ adr, envExample, compose }) {
  const blocks = [...adr.matchAll(/^## Policy contract\r?\n\s*```json\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
  requirePolicy(blocks.length === 1, "ADR_CONTRACT_MISSING_OR_DUPLICATED");
  const policy = parseJson(blocks[0][1]);
  validatePhotoPolicy(policy);

  const example = [...envExample.matchAll(/^# photo-policy\.([a-z]+)=(.+)$/gm)];
  const sections = ["storage", "upload", "stored", "thumbnail", "processing", "retention", "ai", "deployment"];
  const examplePolicy = Object.fromEntries(example.map(([, key, value]) => [key, parseJson(value)]));
  const deploymentPolicy = Object.fromEntries(sections.map((key) => [key, policy[key]]));
  const storageSettings = [...envExample.matchAll(/^(?:#[ \t]*)?VET_STORAGE=(.*)$/gm)]
    .map(([, value]) => value.trim());
  requirePolicy(example.length === sections.length && isDeepStrictEqual(examplePolicy, deploymentPolicy) &&
    isDeepStrictEqual(storageSettings, ["postgres"]), "ENV_POLICY_MISMATCH");

  // Check the app stanza specifically. The migration service selects postgres independently.
  const app = /^  app:\r?\n([\s\S]*?)(?=^  [\w-]+:|(?![\s\S]))/m.exec(compose)?.[1] ?? "";
  requirePolicy(/^    env_file: \.env[ \t]*\r?$/m.test(app) &&
    /^      VET_MODE: "\$\{VET_MODE:-production\}"[ \t]*\r?$/m.test(app) &&
    /^      VET_STORAGE: "\$\{VET_STORAGE:-(?:sqlite|postgres)\}"[ \t]*\r?$/m.test(app), "DEPLOYMENT_POLICY_MISMATCH");
  return policy;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
    const policy = checkPhotoPolicy({
      adr: read("../docs/devops/adr-patient-photo-storage.md"),
      envExample: read("../.env.example"),
      compose: read("../docker-compose.deploy.yml"),
    });
    console.log(`Photo policy: ${policy.storage.production} in production, ${policy.storage.development} in development/test.`);
    console.log("Deployment blocked: clinic owner approval required for visit retention/archive and clinical use.");
  } catch (error) {
    const code = error instanceof PhotoPolicyError ? error.message : "REQUIRED_INPUT_UNREADABLE";
    console.error(`PHOTO_POLICY_INVALID: ${code}`);
    process.exitCode = 1;
  }
}
