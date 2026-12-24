// #53 MA-11 UNIT tests: the K5 registry, the retained-row projection, batching and manifests, policy rules for
// five-year compliance classes, and the prescription-drop computation behind the revert/restore guard.
// Pure functions only; synthetic data.
import test from "node:test";
import assert from "node:assert/strict";
import { RETAINED_TABLES, RETAINED_COLUMNS, RETAINED_ID_COLUMN, minRetentionDays } from "../lib/storage/retainedTables.js";
import {
  RETAINED_MANIFEST_FORMAT, projectRetainedRow, planRetainedBatches, retainedRecordProblems, retainedPolicyRefusal,
} from "../lib/archive/retained.js";
import { buildManifest, verifyManifest, MANIFEST_FORMAT, GENESIS } from "../lib/archive/batch.js";
import { validatePolicy, classify } from "../lib/archive/policy.js";
import { createSigner, generateSigningKeyPair } from "../lib/archive/signing.js";
import { droppedPrescriptions, validateForceReason, PRESCRIPTION_FORCE_ACTION } from "../lib/prescriptionRetention.js";

const FIVE_YEARS = 1827;

function policyInput(overrides = {}) {
  return {
    policyFormat: 1, policyVersion: "synthetic-retention-1", status: "test", environment: "test", synthetic: true,
    target: { provider: "s3", region: "us-east-1", endpoint: "http://127.0.0.1:9", forcePathStyle: true, prefix: "test-archive" },
    classes: {
      clinical: { bucket: "t-clinical", retention: { mode: "COMPLIANCE", days: 1 } },
      "agent-messages": { bucket: "t-agent-messages", retention: { mode: "COMPLIANCE", days: FIVE_YEARS } },
      "controlled-substances": { bucket: "t-controlled", retention: { mode: "COMPLIANCE", days: FIVE_YEARS } },
    },
    classification: [{ match: "patient.*", class: "clinical" }, { match: "agent.*", class: "clinical" }, { match: "prescription.*", class: "clinical" }],
    batching: { maxEvents: 2, maxBytes: 65536 },
    delivery: { maxAttempts: 2, baseDelayMs: 1, maxBatchesPerRun: 50, alertAfterMs: 1000 },
    holds: { enabled: true, requiredApprovals: 2 },
    disposition: { enabled: true, requiredApprovals: 2 },
    ...overrides,
  };
}

const agentRow = (seq, extra = {}) => ({
  seq, message_id: `m-${seq}`, conversation_id: "c-1", run_id: null, from_agent: "clinic", to_agent: "rx-recommendation", kind: "request",
  content: `Synthetic request ${seq}`, initiator: JSON.stringify({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" }),
  created_at: "2026-12-24T10:00:00.000Z", event_id: `e-${seq}`, prev_hash: seq === 1 ? "0".repeat(64) : `h-${seq - 1}`, hash: `h-${seq}`, ...extra,
});

test("retention-unit: the K5 registry is exactly the contract and five years is 1827 days", () => {
  assert.deepEqual(RETAINED_TABLES, [
    { table: "agent_messages", archiveClass: "agent-messages", minYears: 5 },
    { table: "controlled_substance_log", archiveClass: "controlled-substances", minYears: 5 },
  ]);
  assert.ok(Object.isFrozen(RETAINED_TABLES));
  assert.throws(() => { RETAINED_TABLES.push({}); }, TypeError);
  assert.equal(minRetentionDays(5), FIVE_YEARS);
  // Every column except seq is archived, so the source hash chain can be re-checked from the archive.
  assert.deepEqual(RETAINED_COLUMNS.controlled_substance_log, ["entry_id", "visit_id", "patient_id", "drug_name", "fda_reference", "schedule",
    "quantity", "units", "prescribed_by", "dea_registration", "prescribed_at", "approved_by", "event_id", "prev_hash", "hash"]);
  assert.equal(RETAINED_ID_COLUMN.agent_messages, "message_id");
  assert.equal(RETAINED_ID_COLUMN.controlled_substance_log, "entry_id");
});

test("retention-unit: rows are projected by allowlist, sequenced by seq and refused when malformed", () => {
  const record = projectRetainedRow("agent_messages", { ...agentRow(3), unexpected_column: "dropped" }, { clinicId: "north" });
  assert.deepEqual(Object.keys(record).sort(), ["clinicId", "eventId", "row", "schemaVersion", "sequence", "table"]);
  assert.equal(record.sequence, 3);
  assert.equal(record.eventId, "m-3");
  assert.equal(record.row.unexpected_column, undefined);
  assert.equal(record.row.seq, undefined);
  assert.deepEqual(Object.keys(record.row), RETAINED_COLUMNS.agent_messages);
  assert.deepEqual(retainedRecordProblems(record, { clinicId: "north", table: "agent_messages" }), []);
  assert.deepEqual(retainedRecordProblems({ ...record, extra: 1 }, { clinicId: "north", table: "agent_messages" }), ["record_not_allowlisted"]);
  assert.deepEqual(retainedRecordProblems(record, { clinicId: "south", table: "agent_messages" }), ["clinic_mismatch"]);
  assert.deepEqual(retainedRecordProblems(record, { clinicId: "north", table: "controlled_substance_log" }), ["class_mismatch"]);
  for (const bad of [{ seq: 0 }, { seq: 1.5 }, { message_id: "" }, { content: { nested: true } }, { hash: undefined }]) {
    assert.throws(() => projectRetainedRow("agent_messages", { ...agentRow(1), ...bad }, { clinicId: "north" }), { code: "ARCHIVE_EVENT_INVALID" });
  }
  assert.throws(() => projectRetainedRow("audit_events", agentRow(1), { clinicId: "north" }), { code: "ARCHIVE_EVENT_INVALID" });
});

test("retention-unit: retained batches are bounded, contiguous and signed in their own manifest format", () => {
  const policy = validatePolicy(policyInput());
  const rows = [1, 2, 3, 4, 5].map((seq) => agentRow(seq));
  const plan = planRetainedBatches(rows, { policy, clinicId: "north", table: "agent_messages", archiveClass: "agent-messages" });
  assert.equal(plan.halted, null);
  assert.deepEqual(plan.batches.map((b) => b.records.map((r) => r.sequence)), [[1, 2], [3, 4], [5]]);
  assert.ok(plan.batches.every((b) => b.archiveClass === "agent-messages"));
  assert.throws(() => planRetainedBatches([agentRow(1), agentRow(3)], { policy, clinicId: "north", table: "agent_messages", archiveClass: "agent-messages" }),
    { code: "ARCHIVE_SOURCE_GAP" });
  const halted = planRetainedBatches([agentRow(1), { ...agentRow(2), kind: { bad: true } }], { policy, clinicId: "north", table: "agent_messages", archiveClass: "agent-messages" });
  assert.deepEqual([halted.batches.length, halted.halted], [1, { code: "ARCHIVE_EVENT_INVALID", sequence: 2 }]);

  const { privateKeyPem, publicKeyPem } = generateSigningKeyPair();
  const signer = createSigner({ privateKeyPem, keyId: "unit" });
  const built = buildManifest({ clinicId: "north", archiveClass: "agent-messages", policyVersion: policy.policyVersion, batchIndex: 0,
    previousBatchHash: GENESIS, records: plan.batches[0].records, signer, format: RETAINED_MANIFEST_FORMAT });
  assert.equal(built.manifest.format, RETAINED_MANIFEST_FORMAT);
  const checkRecord = (record) => retainedRecordProblems(record, { clinicId: "north", table: "agent_messages" });
  const options = { publicKeyPem, clinicId: "north", archiveClass: "agent-messages", format: RETAINED_MANIFEST_FORMAT, checkRecord };
  assert.deepEqual(verifyManifest(built.body, options).errors, []);
  // An audit verifier (the default format) does not accept a retained manifest, and tampering is detected.
  assert.ok(verifyManifest(built.body, { publicKeyPem, clinicId: "north" }).errors.includes("manifest_format"));
  assert.notEqual(MANIFEST_FORMAT, RETAINED_MANIFEST_FORMAT);
  const tampered = built.body.toString("utf8").replace("Synthetic request 1", "Synthetic request X");
  assert.ok(verifyManifest(tampered, options).errors.includes("event_hash_mismatch"));
});

test("retention-unit: policy requires five-year COMPLIANCE classes for retained tables with rows", () => {
  const policy = validatePolicy(policyInput());
  assert.equal(retainedPolicyRefusal(policy, ["agent_messages", "controlled_substance_log"]), null);
  // Absent or empty tables need no class.
  const { "controlled-substances": _cs, ...withoutControlled } = policyInput().classes;
  const partial = validatePolicy(policyInput({ classes: withoutControlled }));
  assert.equal(retainedPolicyRefusal(partial, ["agent_messages"]), null);
  assert.equal(retainedPolicyRefusal(partial, ["agent_messages", "controlled_substance_log"]), "POLICY_RETENTION_REQUIRED");

  const weaker = (retention) => policyInput({ classes: { ...policyInput().classes, "agent-messages": { bucket: "t-agent-messages", retention } } });
  assert.throws(() => validatePolicy(weaker({ mode: "GOVERNANCE", days: FIVE_YEARS })), { code: "POLICY_INVALID" });
  assert.throws(() => validatePolicy(weaker({ mode: "COMPLIANCE", days: FIVE_YEARS - 1 })), { code: "POLICY_INVALID" });
  assert.doesNotThrow(() => validatePolicy(weaker({ mode: "COMPLIANCE", days: FIVE_YEARS + 365 })));
  // Audit events never go to a retained class (it holds table rows with its own sequence).
  assert.throws(() => validatePolicy(policyInput({ classification: [{ match: "agent.*", class: "agent-messages" }] })), { code: "POLICY_INVALID" });
  // agent.message audit events stay in the audit class the classification gives them.
  assert.equal(classify(policy, "agent.message"), "clinical");
  assert.equal(classify(policy, PRESCRIPTION_FORCE_ACTION), "clinical");
});

test("retention-unit: droppedPrescriptions finds saved entries a revert or restore would remove or rewrite", () => {
  const saved = (name, at = "2026-12-01T10:00:00.000Z") => ({ name, dosage: "1", frequency: "daily", route: "oral", instructions: "-", prescribedAt: at });
  const before = [
    { id: "v1", patientId: "p1", medications: [saved("A"), saved("B"), { name: "Unsaved draft", dosage: "1", frequency: "daily", route: "oral", instructions: "-" }] },
    { id: "v2", patientId: "p1", medications: [saved("C")] },
    { id: "v3", patientId: "p1" },
  ];
  assert.deepEqual(droppedPrescriptions(before, before), []);
  // Adding entries or visits never drops anything.
  assert.deepEqual(droppedPrescriptions(before, [...before, { id: "v4", medications: [saved("D")] }]), []);
  // A removed visit drops all its saved entries; an entry without prescribedAt is not a saved record.
  assert.deepEqual(droppedPrescriptions(before, before.slice(1)).map((d) => [d.visitId, d.name]), [["v1", "A"], ["v1", "B"]]);
  // A rewritten entry is a drop too (the saved record would no longer exist unchanged).
  const rewritten = [{ ...before[0], medications: [saved("A"), { ...saved("B"), dosage: "2" }] }, before[1]];
  assert.deepEqual(droppedPrescriptions(before, rewritten).map((d) => [d.visitId, d.index, d.name]), [["v1", 1, "B"]]);
  // Duplicates are a multiset: one surviving copy covers one saved copy.
  const twice = [{ id: "v1", medications: [saved("A"), saved("A")] }];
  assert.equal(droppedPrescriptions(twice, [{ id: "v1", medications: [saved("A")] }]).length, 1);
  // null means the record is gone (a revert of a creation).
  assert.equal(droppedPrescriptions([before[1]], [null]).length, 1);
});

test("retention-unit: the force reason must be 10 to 500 characters of text", () => {
  for (const ok of ["Duplicate entry", "x".repeat(10), "y".repeat(500), "  padded reason ok  "]) assert.equal(validateForceReason(ok), ok.trim());
  for (const bad of [undefined, null, "", "too short", " ".repeat(20), "z".repeat(501), 42]) {
    assert.throws(() => validateForceReason(bad), { code: "PRESCRIPTION_FORCE_REASON_INVALID" });
  }
});
