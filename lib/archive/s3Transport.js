// #18 S3-compatible implementation of the archive transport port (see lib/archive/port.js). Each factory
// builds a client from ONE identity and exposes only that role's capabilities:
//   writer   -> appendIfAbsent (conditional create only; 412 -> ARCHIVE_EXISTS, never read back)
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
import { MAX_OBJECT_BYTES } from "./port.js";

const DEFAULT_TIMEOUT_MS = 10000;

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

// Bounds are checked BEFORE buffering: a declared length over the cap is refused without reading the body, and
// an undeclared or understated length is streamed with a running cap and the connection is abandoned at the cap.
async function readBody(body, contentLength) {
  const abandon = () => { try { body?.destroy?.(); } catch { /* already closed */ } };
  if (Number.isFinite(contentLength) && contentLength > MAX_OBJECT_BYTES) { abandon(); throw archiveError("ARCHIVE_OBJECT_TOO_LARGE"); }
  if (!body || typeof body[Symbol.asyncIterator] !== "function") throw archiveError("ARCHIVE_UNAVAILABLE");
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_OBJECT_BYTES) { abandon(); throw archiveError("ARCHIVE_OBJECT_TOO_LARGE"); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest();

export function createWriterTransport(options) {
  const { policy } = options;
  const { client, send } = makeClient(options);
  // Append-only: the writer identity holds s3:PutObject and nothing else. An existing key (412) is NOT
  // interpreted here (the writer cannot read it): it is surfaced as ARCHIVE_EXISTS for operator reconciliation.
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
      if (error.precondition) throw archiveError("ARCHIVE_EXISTS");
      throw error;
    }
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
    const body = await readBody(output.Body, output.ContentLength);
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
