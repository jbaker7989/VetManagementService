// #18 archive lane UNIT tests: pure policy, projection, batching, manifest/chain/signature, coverage,
// hold/disposition case rules and retry bounds. Synthetic data only. Real provider, SQLite, HTTP and CLI
// behaviour is covered by test/archive/*.archive.test.js (npm run test:archive), never by mocks here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildAuditEvent } from "../lib/auditEvents.js";
import { validatePolicy, assertActivatable, classify } from "../lib/archive/policy.js";
import { projectEvent } from "../lib/archive/canonical.js";
import { planBatches, buildManifest, verifyManifest, verifyCoverage, batchKey } from "../lib/archive/batch.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { validateHoldCase, validateDispositionManifest } from "../lib/archive/holds.js";
import { computeBackoff } from "../lib/archive/delivery.js";

const DRAFT = JSON.parse(readFileSync(new URL("./fixtures/archive/draft-policy.json", import.meta.url), "utf8"));

// Explicitly SYNTHETIC test policy: 1-day retention, local endpoint, test environment. Never a production value.
function syntheticTestPolicy(overrides = {}) {
  return {
    policyFormat: 1,
    policyVersion: "synthetic-test-1",
    status: "test",
    environment: "test",
    synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      security: { bucket: "t-security", retention: { mode: "COMPLIANCE", days: 1 } },
    },
    classification: [
      { match: "patient.*", class: "clinical" },
      { match: "visit.*", class: "clinical" },
      { match: "storage.migrate", class: "clinical" },
      { match: "auth.*", class: "security" },
    ],
    batching: { maxEvents: 3, maxBytes: 65536 },
    delivery: { maxAttempts: 3, baseDelayMs: 10, maxBatchesPerRun: 50, alertAfterMs: 1000 },
    holds: { enabled: true, requiredApprovals: 2 },
    disposition: { enabled: true, requiredApprovals: 2 },
    ...overrides,
  };
}

const actor = { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" };
let seq = 0;
function event(action, extra = {}) {
  seq += 1;
  return { ...buildAuditEvent({ action, actor, target: { type: "patient", id: `p-${seq}` }, metadata: { source: "test", fields: ["name"] }, ...extra }, { boundClinicId: "north" }), sequence: seq };
}

test("archive-unit: draft, unapproved, test-in-production and default-less policies are refused", () => {
  // The draft proposal parses structurally but can never be activated, in any environment.
  const draft = validatePolicy(DRAFT);
  assert.throws(() => assertActivatable(draft, { nodeEnv: "production" }), { code: "POLICY_DRAFT" });
  assert.throws(() => assertActivatable(draft, { nodeEnv: "development" }), { code: "POLICY_DRAFT" });

  const testPolicy = validatePolicy(syntheticTestPolicy());
  assert.doesNotThrow(() => assertActivatable(testPolicy, { nodeEnv: "test" }));
  assert.throws(() => assertActivatable(testPolicy, { nodeEnv: "production" }), { code: "POLICY_TEST_IN_PRODUCTION" });
  // Test policies must say they are synthetic.
  assert.throws(() => validatePolicy(syntheticTestPolicy({ synthetic: false })), { code: "POLICY_INVALID" });

  // No defaults: missing retention days, missing class mapping or missing delivery bounds are invalid.
  const noDays = syntheticTestPolicy();
  noDays.classes = { clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE" } } };
  assert.throws(() => validatePolicy(noDays), { code: "POLICY_INVALID" });
  const { delivery, ...noDelivery } = syntheticTestPolicy();
  assert.ok(delivery);
  assert.throws(() => validatePolicy(noDelivery), { code: "POLICY_INVALID" });
  assert.throws(() => validatePolicy(syntheticTestPolicy({ classification: [{ match: "patient.*", class: "missing" }] })), { code: "POLICY_INVALID" });
  assert.throws(() => validatePolicy({ ...syntheticTestPolicy(), unexpected: 1 }), { code: "POLICY_INVALID" });

  // Production requires approved status and an approval record, and refuses GOVERNANCE (bypassable) retention.
  const prodUnapproved = { ...syntheticTestPolicy(), status: "test", environment: "production", synthetic: undefined };
  assert.throws(() => validatePolicy(prodUnapproved), { code: "POLICY_INVALID" });
  const approvedNoRecord = { ...syntheticTestPolicy(), status: "approved", environment: "production", synthetic: undefined };
  assert.throws(() => validatePolicy(approvedNoRecord), { code: "POLICY_INVALID" });
  const governance = { ...approvedNoRecord, target: { provider: "s3", region: "us-east-1", prefix: "synthetic-unit" }, approval: { approvedBy: "synthetic-approver", approvedAt: "2026-01-01", reference: "SYNTHETIC-UNIT" },
    classes: { clinical: { bucket: "b", retention: { mode: "GOVERNANCE", days: 1 } }, security: { bucket: "c", retention: { mode: "COMPLIANCE", days: 1 } } } };
  assert.throws(() => validatePolicy(governance), { code: "POLICY_INVALID" });
  // A structurally approved SYNTHETIC record (unit only) is accepted by the validator; nothing in the repo is approved.
  const approved = validatePolicy({ ...governance, classes: syntheticTestPolicy().classes });
  assert.doesNotThrow(() => assertActivatable(approved, { nodeEnv: "production" }));

  // Classification: exact match or "prefix.*"; anything else is unclassified (null), never a default class.
  assert.equal(classify(testPolicy, "patient.update"), "clinical");
  assert.equal(classify(testPolicy, "storage.migrate"), "clinical");
  assert.equal(classify(testPolicy, "storage.restore"), null);
  assert.equal(classify(testPolicy, "patientx.update"), null);
});

test("archive-unit: projection keeps only allowlisted metadata and never copies protected revisions or values", () => {
  const source = { ...event("patient.update"), protectedRevisionRef: "rev-1", before: { name: "Rex" }, after: { name: "Max" }, prompt: "secret prompt" };
  const record = projectEvent(source, { clinicId: "north" });
  assert.equal(record.eventId, source.eventId);
  assert.equal(record.sequence, source.sequence);
  assert.equal(record.hasProtectedRevision, true);
  for (const key of ["protectedRevisionRef", "before", "after", "prompt"]) assert.equal(Object.hasOwn(record, key), false, key);
  assert.deepEqual(record.metadata, { fields: ["name"], source: "test" });
  assert.doesNotMatch(JSON.stringify(record), /Rex|Max|secret prompt|rev-1/);

  // Metadata is re-validated: a free-form value smuggled into metadata is refused, not copied.
  assert.throws(() => projectEvent({ ...event("patient.update"), metadata: { note: "Owner phone 555" } }, { clinicId: "north" }), { code: "ARCHIVE_EVENT_INVALID" });
  // Wrong clinic and missing sequence/eventId are refused with generic codes.
  assert.throws(() => projectEvent(event("patient.update"), { clinicId: "south" }), (error) => error.code === "ARCHIVE_CLINIC_MISMATCH" && !/north|south/.test(error.message));
  assert.throws(() => projectEvent({ ...event("patient.update"), sequence: undefined }, { clinicId: "north" }), { code: "ARCHIVE_EVENT_INVALID" });
  assert.throws(() => projectEvent({ ...event("patient.update"), schemaVersion: 99 }, { clinicId: "north" }), { code: "ARCHIVE_EVENT_INVALID" });
});

test("archive-unit: batches are bounded, class-homogeneous and stop at unclassified actions", () => {
  const policy = validatePolicy(syntheticTestPolicy());
  const events = [event("patient.create"), event("patient.update"), event("patient.update"), event("patient.update"),
    event("auth.login", { target: undefined }), event("visit.create"), event("storage.restore"), event("patient.update")];
  const { batches, halted } = planBatches(events, { policy, clinicId: "north" });
  assert.deepEqual(batches.map((b) => [b.archiveClass, b.records.map((r) => r.sequence)]), [
    ["clinical", [events[0].sequence, events[1].sequence, events[2].sequence]],
    ["clinical", [events[3].sequence]],
    ["security", [events[4].sequence]],
    ["clinical", [events[5].sequence]],
  ]);
  assert.deepEqual(halted, { code: "ARCHIVE_UNCLASSIFIED", sequence: events[6].sequence });

  // Byte bound: a tiny maxBytes yields one event per batch, never an empty batch.
  const tight = validatePolicy(syntheticTestPolicy({ batching: { maxEvents: 100, maxBytes: 64 } }));
  const single = planBatches(events.slice(0, 3), { policy: tight, clinicId: "north" });
  assert.deepEqual(single.batches.map((b) => b.records.length), [1, 1, 1]);
  // Non-contiguous source sequences are refused (gap in committed source).
  assert.throws(() => planBatches([events[0], events[2]], { policy, clinicId: "north" }), { code: "ARCHIVE_SOURCE_GAP" });
});

test("archive-unit: manifests are deterministic, chained and signed; tampering, reordering, gaps and wrong keys are detected", () => {
  const keys = generateSigningKeyPair();
  const signer = createSigner({ privateKeyPem: keys.privateKeyPem, keyId: "test-key" });
  const policy = validatePolicy(syntheticTestPolicy());
  const events = [event("patient.create"), event("patient.update"), event("patient.update"), event("patient.update")];
  const { batches } = planBatches(events, { policy, clinicId: "north" });
  const first = buildManifest({ clinicId: "north", archiveClass: "clinical", policyVersion: policy.policyVersion, batchIndex: 0, previousBatchHash: "genesis", records: batches[0].records, signer });
  const again = buildManifest({ clinicId: "north", archiveClass: "clinical", policyVersion: policy.policyVersion, batchIndex: 0, previousBatchHash: "genesis", records: batches[0].records, signer });
  assert.equal(first.body.toString("utf8"), again.body.toString("utf8"), "replay must be byte-identical");
  assert.match(first.sha256, /^[a-f0-9]{64}$/);
  const second = buildManifest({ clinicId: "north", archiveClass: "clinical", policyVersion: policy.policyVersion, batchIndex: 1, previousBatchHash: first.batchHash, records: batches[1].records, signer });
  assert.equal(batchKey({ prefix: "p", clinicId: "north", archiveClass: "clinical", batchIndex: 1, firstSequence: 4, lastSequence: 4 }), "p/clinics/north/clinical/batches/000000000001-000000000000004-000000000000004.json");

  const opts = { publicKeyPem: keys.publicKeyPem, clinicId: "north", archiveClass: "clinical" };
  assert.deepEqual(verifyManifest(first.body, { ...opts, expectedPreviousBatchHash: "genesis", expectedBatchIndex: 0 }).errors, []);
  assert.deepEqual(verifyManifest(second.body, { ...opts, expectedPreviousBatchHash: first.batchHash, expectedBatchIndex: 1 }).errors, []);

  const mutate = (fn) => { const m = JSON.parse(first.body.toString("utf8")); fn(m); return Buffer.from(JSON.stringify(m)); };
  assert.ok(verifyManifest(mutate((m) => { m.events[1].record.action = "patient.delete"; }), opts).errors.includes("event_hash_mismatch"));
  // Recomputing the altered event hash still breaks the chain and the signed batch hash.
  const reordered = verifyManifest(mutate((m) => { m.events.reverse(); }), opts).errors;
  assert.ok(reordered.includes("chain_mismatch") || reordered.includes("sequence_order"));
  assert.ok(verifyManifest(mutate((m) => { m.events.splice(1, 1); m.eventCount = 2; }), opts).errors.some((code) => ["chain_mismatch", "batch_hash_mismatch", "sequence_order"].includes(code)));
  assert.ok(verifyManifest(mutate((m) => { m.clinicId = "south"; }), opts).errors.includes("clinic_mismatch"));
  assert.ok(verifyManifest(second.body, { ...opts, expectedPreviousBatchHash: "genesis" }).errors.includes("previous_batch_mismatch"));
  const other = generateSigningKeyPair();
  assert.ok(verifyManifest(first.body, { ...opts, publicKeyPem: other.publicKeyPem }).errors.includes("signature_invalid"));
  assert.ok(verifyManifest(Buffer.from("not json"), opts).errors.includes("manifest_unreadable"));

  // Coverage across classes: contiguity, gaps and duplicate event IDs / sequences.
  const m1 = verifyManifest(first.body, opts).manifest;
  const m2 = verifyManifest(second.body, opts).manifest;
  const start = { expectedFirstSequence: events[0].sequence };
  assert.deepEqual(verifyCoverage([m2, m1], start), { ok: true, eventCount: 4, firstSequence: events[0].sequence, lastSequence: events[3].sequence, gaps: [], duplicates: [] });
  const gap = verifyCoverage([m2], start);
  assert.equal(gap.ok, false);
  assert.deepEqual(gap.gaps, [{ from: events[0].sequence, to: events[2].sequence }]);
  assert.equal(verifyCoverage([m1, m1, m2], start).duplicates.length, 3);
});

test("archive-unit: hold and disposition cases require an enabled policy, two distinct approvers and exact versions", () => {
  const policy = validatePolicy(syntheticTestPolicy());
  const holdCase = { caseId: "SYN-CASE-1", synthetic: true, reason: "investigation", approvals: [{ by: "owner-a", role: "compliance_owner" }, { by: "sec-b", role: "security_operator" }],
    objects: [{ archiveClass: "clinical", key: "k1", versionId: "v1" }] };
  assert.doesNotThrow(() => validateHoldCase(policy, holdCase));
  assert.throws(() => validateHoldCase(policy, { ...holdCase, approvals: [holdCase.approvals[0], { ...holdCase.approvals[0] }] }), { code: "HOLD_CASE_INVALID" });
  assert.throws(() => validateHoldCase(policy, { ...holdCase, objects: [{ archiveClass: "clinical", key: "k1" }] }), { code: "HOLD_CASE_INVALID" });
  assert.throws(() => validateHoldCase(policy, { ...holdCase, objects: [{ archiveClass: "unknown", key: "k1", versionId: "v1" }] }), { code: "HOLD_CASE_INVALID" });
  assert.throws(() => validateHoldCase(validatePolicy(syntheticTestPolicy({ holds: { enabled: false, requiredApprovals: 2 } })), holdCase), { code: "HOLDS_DISABLED" });
  assert.throws(() => validateHoldCase(validatePolicy(DRAFT), holdCase), { code: "POLICY_DRAFT" });

  const manifest = { manifestId: "SYN-DISP-1", synthetic: true, approvals: holdCase.approvals, objects: [{ archiveClass: "clinical", key: "k1", versionId: "v1" }] };
  assert.doesNotThrow(() => validateDispositionManifest(policy, manifest));
  assert.throws(() => validateDispositionManifest(validatePolicy(syntheticTestPolicy({ disposition: { enabled: false, requiredApprovals: 2 } })), manifest), { code: "DISPOSITION_DISABLED" });
  assert.throws(() => validateDispositionManifest(policy, { ...manifest, approvals: [holdCase.approvals[0]] }), { code: "DISPOSITION_MANIFEST_INVALID" });
  assert.throws(() => validateDispositionManifest(policy, { ...manifest, objects: [] }), { code: "DISPOSITION_MANIFEST_INVALID" });
  assert.throws(() => validateDispositionManifest(validatePolicy(DRAFT), manifest), { code: "POLICY_DRAFT" });
});

test("archive-unit: retry backoff is finite and bounded", () => {
  assert.equal(computeBackoff(1, 100), 100);
  assert.equal(computeBackoff(2, 100), 200);
  assert.equal(computeBackoff(3, 100), 400);
  assert.equal(computeBackoff(30, 100), 30000, "capped at 30 s");
  assert.throws(() => computeBackoff(0, 100), RangeError);
  assert.throws(() => validatePolicy(syntheticTestPolicy({ delivery: { maxAttempts: 0, baseDelayMs: 10, maxBatchesPerRun: 1, alertAfterMs: 1 } })), { code: "POLICY_INVALID" });
  assert.throws(() => validatePolicy(syntheticTestPolicy({ delivery: { maxAttempts: 1000, baseDelayMs: 10, maxBatchesPerRun: 1, alertAfterMs: 1 } })), { code: "POLICY_INVALID" });
});
