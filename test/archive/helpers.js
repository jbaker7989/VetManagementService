// Shared helpers for #18 real-provider tests. They REQUIRE the fixture started by scripts/test-archive.js
// (npm run test:archive); a missing fixture fails loudly instead of skipping. Synthetic data only.
import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  S3Client, CreateBucketCommand, PutObjectLockConfigurationCommand, PutBucketPolicyCommand,
} from "@aws-sdk/client-s3";
import { createStore } from "../../lib/store.js";

export function fixture() {
  const env = process.env;
  const required = ["ENDPOINT", "CONTAINER", "ROOT_ACCESS_KEY", "ROOT_SECRET_KEY", "WRITER_ACCESS_KEY", "VERIFIER_ACCESS_KEY", "HOLD_ACCESS_KEY", "DISPOSER_ACCESS_KEY"];
  const missing = required.filter((name) => !env[`ARCHIVE_FIXTURE_${name}`]);
  if (missing.length) throw new Error("Archive provider fixture not running: use `npm run test:archive` (no skip fallback)");
  return { endpoint: env.ARCHIVE_FIXTURE_ENDPOINT, container: env.ARCHIVE_FIXTURE_CONTAINER };
}

export function credentials(role) {
  fixture();
  const upper = role.toUpperCase();
  return { accessKeyId: process.env[`ARCHIVE_FIXTURE_${upper}_ACCESS_KEY`], secretAccessKey: process.env[`ARCHIVE_FIXTURE_${upper}_SECRET_KEY`] };
}

// Env var NAMES (not values) the CLI config uses to find each identity's credentials.
export const credentialEnv = (role) => ({ accessKeyIdEnv: `ARCHIVE_FIXTURE_${role.toUpperCase()}_ACCESS_KEY`, secretAccessKeyEnv: `ARCHIVE_FIXTURE_${role.toUpperCase()}_SECRET_KEY` });

export function rawClient(role) {
  return new S3Client({ endpoint: fixture().endpoint, region: "us-east-1", forcePathStyle: true, credentials: credentials(role), maxAttempts: 1 });
}

export const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" });

const bucketPolicy = (bucket) => {
  const principal = (role) => ({ AWS: [credentials(role).accessKeyId] });
  return JSON.stringify({ Version: "2012-10-17", Statement: [
    // Runtime writer: append-only conditional put. No read, list, version, delete, lock, hold or policy capability.
    { Sid: "WriterAppend", Effect: "Allow", Principal: principal("writer"), Action: ["s3:PutObject"], Resource: [`arn:aws:s3:::${bucket}/*`] },
    // Verifier/restore operator: read-only, version aware.
    { Sid: "VerifierObjects", Effect: "Allow", Principal: principal("verifier"), Action: ["s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectRetention", "s3:GetObjectLegalHold"], Resource: [`arn:aws:s3:::${bucket}/*`] },
    { Sid: "VerifierBucket", Effect: "Allow", Principal: principal("verifier"), Action: ["s3:ListBucket", "s3:ListBucketVersions", "s3:GetBucketObjectLockConfiguration", "s3:GetBucketVersioning"], Resource: [`arn:aws:s3:::${bucket}`] },
    // Hold administrator: legal hold only.
    { Sid: "HoldObjects", Effect: "Allow", Principal: principal("hold"), Action: ["s3:PutObjectLegalHold", "s3:GetObjectLegalHold"], Resource: [`arn:aws:s3:::${bucket}/*`] },
    // Disposition operator: exact version delete only (provider locks still apply).
    { Sid: "DisposerObjects", Effect: "Allow", Principal: principal("disposer"), Action: ["s3:DeleteObjectVersion"], Resource: [`arn:aws:s3:::${bucket}/*`] },
  ] });
};

// Creates synthetic Object Lock buckets (COMPLIANCE, 1-day TEST default retention unless `retentionDays: null`).
export async function provisionBuckets(classes, { retentionDays = 1 } = {}) {
  const root = rawClient("root");
  const suffix = crypto.randomBytes(4).toString("hex");
  const buckets = {};
  for (const cls of classes) {
    const bucket = `t${suffix}-${cls}`;
    await root.send(new CreateBucketCommand({ Bucket: bucket, ObjectLockEnabledForBucket: true }));
    if (retentionDays !== null) {
      await root.send(new PutObjectLockConfigurationCommand({ Bucket: bucket, ObjectLockConfiguration: {
        ObjectLockEnabled: "Enabled", Rule: { DefaultRetention: { Mode: "COMPLIANCE", Days: retentionDays } } } }));
    }
    await root.send(new PutBucketPolicyCommand({ Bucket: bucket, Policy: bucketPolicy(bucket) }));
    buckets[cls] = bucket;
  }
  root.destroy();
  return buckets;
}

// Explicitly SYNTHETIC TEST policy for the local fixture: status "test", 1-day retention, never production.
export function syntheticPolicy(buckets, overrides = {}) {
  return {
    policyFormat: 1,
    policyVersion: "synthetic-test-1",
    status: "test",
    environment: "test",
    synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: fixture().endpoint, forcePathStyle: true, prefix: "vetscribe-audit-test" },
    classes: Object.fromEntries(Object.entries(buckets).map(([cls, bucket]) => [cls, { bucket, retention: { mode: "COMPLIANCE", days: 1 } }])),
    classification: [
      { match: "storage.migrate", class: "clinical" },
      { match: "patient.*", class: "clinical" },
      { match: "visit.*", class: "clinical" },
      { match: "storage.legacy_import", class: "clinical" },
      { match: "auth.*", class: "security" },
    ].filter((rule) => buckets[rule.class]),
    batching: { maxEvents: 4, maxBytes: 65536 },
    delivery: { maxAttempts: 2, baseDelayMs: 20, maxBatchesPerRun: 100, alertAfterMs: 200 },
    holds: { enabled: true, requiredApprovals: 2 },
    disposition: { enabled: true, requiredApprovals: 2 },
    ...overrides,
  };
}

export const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

export async function tempDir(t, prefix) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export function openStore(directory) {
  return createStore({ patientsPath: path.join(directory, "patients.json"), visitsPath: path.join(directory, "visits.json") });
}

// Seeds a real SQLite clinic authority with synthetic patients; returns the committed audit events.
export async function seedClinic(t, { clinicId = "north", patients = 5, security = 0 } = {}) {
  const directory = await tempDir(t, "vet-archive-src-");
  await writeFile(path.join(directory, "patients.json"), "[]");
  await writeFile(path.join(directory, "visits.json"), "[]");
  const store = openStore(directory);
  await store.bindClinic(clinicId);
  const actor = { ...staff, clinicId };
  for (let i = 1; i <= patients; i += 1) {
    await store.upsertPatient({ name: `SyntheticPet${i}`, species: "cat", owner: { name: "Synthetic Owner", phone: "555-0100" } },
      { actor, source: "test", requestId: `seed-${i}` });
    if (i <= security) await store.appendAuditEvent({ action: "auth.login", outcome: "success", actor, requestId: `login-${i}`, metadata: { source: "test" } });
  }
  const events = await store.listAuditEvents({ limit: 10000 });
  await store.close();
  return { directory, events };
}

// Real loopback HTTP alert receiver (synthetic webhook; no external communication).
export async function alertReceiver(t) {
  const received = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (chunk) => { body += chunk; }).on("end", () => {
      received.push({ headers: request.headers, body: JSON.parse(body) });
      response.writeHead(204).end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}/alerts`, received };
}
