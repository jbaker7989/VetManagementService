// #18 S3-compatible implementation of the archive transport port (see lib/archive/port.js). Each factory
// builds a client from ONE identity and exposes only that role's capabilities:
//   writer   -> appendIfAbsent (conditional create; read-back of the same key only to compare on 412)
//   operator -> listInventory / readVersion / describeVersion / verifyLock (read-only, version aware)
//   hold     -> setLegalHold
//   disposer -> deleteVersion (exact version; the provider's Object Lock still decides)
// The provider's bucket policy / IAM is what actually denies other operations; the narrowed objects only keep
// application code honest. SDK retries are disabled (maxAttempts 1): the archiver owns finite, observable retries.
import crypto from "node:crypto";
import {
  S3Client, PutObjectCommand, GetObjectCommand, ListObjectVersionsCommand, GetObjectRetentionCommand, GetObjectLegalHoldCommand,
  GetObjectLockConfigurationCommand, GetBucketVersioningCommand, PutObjectLegalHoldCommand, DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { archiveError } from "./errors.js";

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_OBJECT_BYTES = 32 * 1024 * 1024;

function makeClient({ policy, credentials, requestTimeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!credentials?.accessKeyId || !credentials?.secretAccessKey) throw archiveError("ARCHIVE_CONFIG_INVALID");
  const client = new S3Client({
    region: policy.target.region,
    ...(policy.target.endpoint ? { endpoint: policy.target.endpoint } : {}),
    forcePathStyle: policy.target.forcePathStyle === true,
    credentials: { accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey, ...(credentials.sessionToken ? { sessionToken: credentials.sessionToken } : {}) },
    maxAttempts: 1,
    requestHandler: { connectionTimeout: requestTimeoutMs, requestTimeout: requestTimeoutMs },
  });
  const send = async (command) => {
    try {
      return await client.send(command, { abortSignal: AbortSignal.timeout(requestTimeoutMs + 1000) });
    } catch (error) {
      throw mapError(error);
    }
  };
  return { client, send };
}

function mapError(error) {
  const status = error?.$metadata?.httpStatusCode;
  if (status === 412 || error?.name === "PreconditionFailed") {
    const mapped = archiveError("ARCHIVE_CONFLICT", error);
    mapped.precondition = true;
    return mapped;
  }
  if (status === 403 || status === 401 || error?.name === "AccessDenied") return archiveError("ARCHIVE_DENIED", error);
  if (status === 404 || ["NoSuchKey", "NoSuchVersion", "NotFound", "NoSuchObjectLockConfiguration"].includes(error?.name)) return archiveError("ARCHIVE_NOT_FOUND", error);
  return archiveError("ARCHIVE_UNAVAILABLE", error);
}

const bucketFor = (policy, archiveClass) => {
  const cls = policy.classes[archiveClass];
  if (!cls) throw archiveError("ARCHIVE_CONFIG_INVALID");
  return cls.bucket;
};

async function readBody(body) {
  const bytes = Buffer.from(await body.transformToByteArray());
  if (bytes.length > MAX_OBJECT_BYTES) throw archiveError("ARCHIVE_CONFLICT");
  return bytes;
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest();

export function createWriterTransport(options) {
  const { policy } = options;
  const { client, send } = makeClient(options);
  async function appendIfAbsent({ archiveClass, key, body, sha256: expectedHex }) {
    const Bucket = bucketFor(policy, archiveClass);
    const digest = sha256(body);
    if (expectedHex && digest.toString("hex") !== expectedHex) throw archiveError("ARCHIVE_CONFLICT");
    try {
      const output = await send(new PutObjectCommand({
        Bucket, Key: key, Body: body, IfNoneMatch: "*", ContentType: "application/json", ChecksumSHA256: digest.toString("base64"),
      }));
      // A durable acknowledgement on a versioned, locked bucket carries the immutable version id.
      if (!output.VersionId) throw archiveError("ARCHIVE_DENIED");
      return { status: "created", versionId: output.VersionId };
    } catch (error) {
      if (!error.precondition) throw error;
    }
    // The key already exists: idempotent only if it is byte-identical to what we would have written.
    let existing;
    try {
      existing = await send(new GetObjectCommand({ Bucket, Key: key }));
    } catch (error) {
      throw error.code === "ARCHIVE_NOT_FOUND" ? archiveError("ARCHIVE_CONFLICT") : error;
    }
    const bytes = await readBody(existing.Body);
    if (!sha256(bytes).equals(digest)) throw archiveError("ARCHIVE_CONFLICT");
    return { status: "exists-identical", versionId: existing.VersionId ?? null };
  }
  return Object.freeze({ role: "writer", appendIfAbsent, close: () => client.destroy() });
}

export function createOperatorTransport(options) {
  const { policy } = options;
  const { client, send } = makeClient(options);

  async function listInventory(archiveClass, { prefix = "" } = {}) {
    const Bucket = bucketFor(policy, archiveClass);
    const versions = [];
    const deleteMarkers = [];
    let KeyMarker;
    let VersionIdMarker;
    for (let page = 0; page < 100000; page += 1) {
      const output = await send(new ListObjectVersionsCommand({ Bucket, Prefix: prefix || undefined, KeyMarker, VersionIdMarker, MaxKeys: 1000 }));
      for (const v of output.Versions ?? []) {
        versions.push({ key: v.Key, versionId: v.VersionId, isLatest: v.IsLatest === true, size: v.Size ?? null, lastModified: v.LastModified ? new Date(v.LastModified).toISOString() : null });
      }
      for (const d of output.DeleteMarkers ?? []) deleteMarkers.push({ key: d.Key, versionId: d.VersionId, isLatest: d.IsLatest === true });
      if (!output.IsTruncated) break;
      KeyMarker = output.NextKeyMarker;
      VersionIdMarker = output.NextVersionIdMarker;
    }
    return { versions, deleteMarkers };
  }

  async function describeVersion({ archiveClass, key, versionId }) {
    const Bucket = bucketFor(policy, archiveClass);
    let retention = null;
    try {
      const output = await send(new GetObjectRetentionCommand({ Bucket, Key: key, VersionId: versionId }));
      if (output.Retention) retention = { mode: output.Retention.Mode ?? null, retainUntil: output.Retention.RetainUntilDate ? new Date(output.Retention.RetainUntilDate).toISOString() : null };
    } catch (error) {
      if (error.code !== "ARCHIVE_NOT_FOUND") throw error;
    }
    let legalHold = "OFF";
    try {
      const output = await send(new GetObjectLegalHoldCommand({ Bucket, Key: key, VersionId: versionId }));
      legalHold = output.LegalHold?.Status === "ON" ? "ON" : "OFF";
    } catch (error) {
      if (error.code !== "ARCHIVE_NOT_FOUND") throw error;
    }
    return { retention, legalHold };
  }

  async function readVersion({ archiveClass, key, versionId }) {
    const Bucket = bucketFor(policy, archiveClass);
    const output = await send(new GetObjectCommand({ Bucket, Key: key, VersionId: versionId }));
    const body = await readBody(output.Body);
    return { body, ...(await describeVersion({ archiveClass, key, versionId })) };
  }

  async function verifyLock(archiveClass) {
    const Bucket = bucketFor(policy, archiveClass);
    const lock = await send(new GetObjectLockConfigurationCommand({ Bucket }));
    const versioning = await send(new GetBucketVersioningCommand({ Bucket }));
    const rule = lock.ObjectLockConfiguration?.Rule?.DefaultRetention;
    return {
      enabled: lock.ObjectLockConfiguration?.ObjectLockEnabled === "Enabled",
      mode: rule?.Mode ?? null,
      days: rule?.Days ?? (rule?.Years ? rule.Years * 365 : null),
      versioning: versioning.Status ?? null,
    };
  }

  return Object.freeze({ role: "operator", listInventory, describeVersion, readVersion, verifyLock, close: () => client.destroy() });
}

export function createHoldTransport(options) {
  const { policy } = options;
  const { client, send } = makeClient(options);
  async function setLegalHold({ archiveClass, key, versionId, status }) {
    if (!["ON", "OFF"].includes(status) || !versionId) throw archiveError("HOLD_CASE_INVALID");
    await send(new PutObjectLegalHoldCommand({ Bucket: bucketFor(policy, archiveClass), Key: key, VersionId: versionId, LegalHold: { Status: status } }));
  }
  return Object.freeze({ role: "hold", setLegalHold, close: () => client.destroy() });
}

export function createDispositionTransport(options) {
  const { policy } = options;
  const { client, send } = makeClient(options);
  async function deleteVersion({ archiveClass, key, versionId }) {
    if (!versionId) throw archiveError("DISPOSITION_MANIFEST_INVALID");
    // Never BypassGovernanceRetention: disposition only succeeds once the provider lock has expired.
    await send(new DeleteObjectCommand({ Bucket: bucketFor(policy, archiveClass), Key: key, VersionId: versionId }));
  }
  return Object.freeze({ role: "disposer", deleteVersion, close: () => client.destroy() });
}
