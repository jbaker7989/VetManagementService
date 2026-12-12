// #21 unit: retained-history classification, redaction, time, identity, coverage and reconciliation rules.
// Pure logic only. Synthetic fixtures; every "sensitive" value below is invented.
import test from "node:test";
import assert from "node:assert/strict";
import {
  activityContentHash, classifyActivityRow, classifyChangeRow, computeCoverage, importEventId, payloadHash, reconcile,
} from "../lib/legacyClassification.js";
import {
  LEGACY_REJECTION_CODES, UNKNOWN_ACTOR, buildImportedAuditEvent, validateAuditInput, validateImportProvenance,
} from "../lib/auditEvents.js";
import { validateStoredCollection } from "../lib/storedRecords.js";
import { projectEvent, toCsv } from "../lib/auditHistory.js";
import { parseCsv } from "../lib/csv.js";

const CUTOFF = "2026-06-01T00:00:00.000Z";
const SOURCE_REF = `sha256:${"a".repeat(64)}`;
const SENSITIVE = ["555-021-4444", "unit-owner@example.test", "9 Unit Synthetic Way", "synthetic private note", "shared-browser", "10.9.8.7", "Bearer unit"];
const staff = { type: "staff", id: "vet-7", clinicId: "north", role: "veterinarian" };
const ctx = (overrides = {}) => ({
  clinicId: "north", cutoff: CUTOFF, sourceKind: "canonical_revision", sourceRef: SOURCE_REF, rowRef: "R1",
  identityEvidence: true, batchId: "run-unit-1", importedAt: "2026-12-12T10:00:00.000Z", knownEventIds: new Set(), ...overrides,
});
const change = (overrides = {}) => ({
  id: "ab12cd34", at: "2026-03-04T05:06:07.000Z", source: "chat", sessionId: "shared-browser", actor: staff,
  type: "patient", recordId: "p-0001",
  before: { id: "p-0001", name: "Unit Cat", owner: { phone: "555-021-0000", email: "old@example.test" } },
  after: { id: "p-0001", name: "Unit Cat", owner: { phone: "555-021-4444", email: "unit-owner@example.test", address: "9 Unit Synthetic Way" }, notes: "synthetic private note" },
  ...overrides,
});
const noSensitive = (value) => {
  const text = JSON.stringify(value);
  for (const secret of SENSITIVE) assert.ok(!text.includes(secret), `leaked ${secret}`);
};

test("#21 unit: a verified legacy change keeps its original time, allowlisted field names and recorded actor, never values", () => {
  const result = classifyChangeRow(change(), ctx());
  assert.equal(result.status, "candidate");
  assert.equal(result.rowKey, "change:ab12cd34");
  assert.equal(result.event.eventId, importEventId("change:ab12cd34"));
  assert.match(result.event.eventId, /^legacy-[0-9a-f]{32}$/);
  assert.equal(result.event.timestamp, "2026-03-04T05:06:07.000Z", "original time, not import time");
  assert.equal(result.event.action, "patient.update");
  assert.deepEqual(result.event.target, { type: "patient", id: "p-0001" });
  assert.deepEqual(result.event.actor, { type: "staff", id: "vet-7", clinicId: "north", role: "veterinarian" });
  assert.equal(result.event.clinicId, "north");
  assert.deepEqual(result.event.metadata, { fields: ["notes", "owner.address", "owner.email", "owner.phone"], fieldCount: 4, source: "migration" });
  assert.deepEqual(result.event.provenance, {
    kind: "legacy_import", batchId: "run-unit-1", importedAt: "2026-12-12T10:00:00.000Z", sourceKind: "canonical_revision",
    sourceRef: SOURCE_REF, rowRef: "R1", originalId: "ab12cd34", originSource: "chat", identity: "recorded", coverageCutoff: CUTOFF,
  });
  assert.equal(result.event.protectedRevisionRef, undefined);
  noSensitive(result.event);
  // A create has no before; a revert is its own class.
  assert.equal(classifyChangeRow(change({ before: null }), ctx()).event.action, "patient.create");
  assert.equal(classifyChangeRow(change({ type: "visit", recordId: "v-0001", revertOf: "ffff0000" }), ctx()).event.action, "visit.revert");
});

test("#21 unit: missing identity is explicit unknown and unverified claims are dropped; IP and session never become identity", () => {
  const missing = classifyChangeRow(change({ actor: undefined, attribution: "unknown" }), ctx());
  assert.deepEqual(missing.event.actor, UNKNOWN_ACTOR);
  assert.equal(missing.event.provenance.identity, "unknown");
  const unverified = classifyChangeRow(change(), ctx({ identityEvidence: false, sourceKind: "change_log" }));
  assert.deepEqual(unverified.event.actor, UNKNOWN_ACTOR, "a claim without cutover evidence is not preserved");
  assert.equal(unverified.event.provenance.identity, "unverified");
  const activity = classifyActivityRow({ ts: "2026-02-01T00:00:00.000Z", level: "info", event: "api_activity", action: "patient_list_read", outcome: "success", ip: "10.9.8.7", sessionId: "shared-browser" },
    ctx({ sourceKind: "activity_export", identityEvidence: false, occurrence: 0 }));
  assert.equal(activity.status, "candidate");
  assert.deepEqual(activity.event.actor, UNKNOWN_ACTOR);
  assert.equal(activity.event.provenance.identity, "unknown");
  noSensitive(activity.event);
  // An unknown-typed actor is unknown even in verified evidence.
  assert.equal(classifyChangeRow(change({ actor: { type: "unknown", id: null, clinicId: null, role: null } }), ctx()).event.provenance.identity, "unknown");
});

test("#21 unit: malformed, unsupported, mistimed, foreign-clinic and non-referenceable rows are rejected with closed codes", () => {
  const cases = [
    [change({ id: undefined }), "missing_row_id"],
    [change({ id: "bad id!" }), "invalid_row_id"],
    [change({ recordId: "legacy patient 7" }), "unsupported_record_id"],
    [change({ type: "restore" }), "unsupported_class"],
    [change({ at: undefined }), "invalid_timestamp"],
    [change({ at: "yesterday" }), "invalid_timestamp"],
    [change({ at: "2026-02-30T00:00:00.000Z" }), "invalid_timestamp"],
    [change({ at: "2026-07-01T00:00:00.000Z" }), "after_cutoff"],
    [change({ actor: { ...staff, clinicId: "south" } }), "clinic_mismatch"],
    [change({ actor: { type: "staff", id: "has space", clinicId: "north", role: "veterinarian" } }), "invalid_identity"],
    [change({ eventId: "11111111-2222-4333-8444-555555555555" }), "unverified_event_reference"],
  ];
  for (const [entry, code] of cases) {
    const result = classifyChangeRow(entry, ctx());
    assert.deepEqual({ status: result.status, code: result.code }, { status: "rejected", code }, code);
    assert.ok(LEGACY_REJECTION_CODES.includes(code));
    noSensitive(result);
  }
  const known = "11111111-2222-4333-8444-555555555555";
  assert.deepEqual(classifyChangeRow(change({ eventId: known }), ctx({ knownEventIds: new Set([known]) })), { status: "duplicate", code: "already_captured" });
  for (const [row, code] of [
    [{ ts: "2026-02-01T00:00:00.000Z", event: "bulk_reads", sessionId: "shared-browser" }, "unsupported_class"],
    [{ ts: "2026-02-01T00:00:00.000Z", event: "tool_call", tool: "rm_rf", args: {} }, "unsupported_tool"],
    [{ ts: "2026-02-01T00:00:00.000Z", event: "api_activity", action: "Bad Action", outcome: "success" }, "invalid_action"],
    [{ ts: "2026-02-01T00:00:00.000Z", event: "api_activity", action: "patient_list_read", outcome: "maybe" }, "invalid_outcome"],
    [{ event: "api_activity", action: "patient_list_read", outcome: "success" }, "invalid_timestamp"],
    [{ schemaVersion: 1, eventId: "foreign-1", action: "patient.update", timestamp: "2026-02-01T00:00:00.000Z" }, "foreign_versioned_event"],
    [[1, 2], "not_object"],
  ]) {
    assert.deepEqual(classifyActivityRow(row, ctx({ sourceKind: "activity_export", occurrence: 0 })), { status: "rejected", code }, code);
  }
  assert.deepEqual(classifyActivityRow({ schemaVersion: 1, eventId: "known-1" }, ctx({ sourceKind: "activity_export", occurrence: 0, knownEventIds: new Set(["known-1"]) })),
    { status: "duplicate", code: "already_captured" });
});

test("#21 unit: tool calls keep only the closed tool name; arguments, IPs and sessions are never copied", () => {
  const row = { ts: "2026-02-01T08:00:00.000Z", level: "info", event: "tool_call", tool: "upsert_patient", args: { owner: { phone: "555-021-4444" }, notes: "synthetic private note" }, sessionId: "shared-browser", ip: "10.9.8.7", source: "chat", actor: "Bearer unit" };
  const result = classifyActivityRow(row, ctx({ sourceKind: "activity_export", identityEvidence: false, occurrence: 0 }));
  assert.equal(result.event.action, "legacy.tool_call");
  assert.deepEqual(result.event.metadata, { tool: "upsert_patient", source: "migration" });
  assert.equal(result.event.provenance.originSource, "chat");
  noSensitive(result);
  const api = classifyActivityRow({ ts: "2026-02-01T08:00:00.000Z", event: "api_activity", action: "patient_contact_read", outcome: "denied", recordId: "p-0002" },
    ctx({ sourceKind: "activity_export", occurrence: 0 }));
  assert.equal(api.event.outcome, "denied");
  assert.deepEqual(api.event.target, { type: "legacy_record", id: "p-0002" });
});

test("#21 unit: row identity is stable across file names and key order, and repeats are distinguished by occurrence", () => {
  const a = { ts: "2026-02-01T00:00:00.000Z", event: "api_activity", action: "patient_list_read", outcome: "success" };
  const b = { outcome: "success", action: "patient_list_read", event: "api_activity", ts: "2026-02-01T00:00:00.000Z" };
  assert.equal(activityContentHash(a), activityContentHash(b));
  assert.equal(payloadHash(a), payloadHash(b));
  const first = classifyActivityRow(a, ctx({ sourceKind: "activity_export", occurrence: 0, sourceRef: `sha256:${"b".repeat(64)}`, rowRef: "L9" }));
  const copy = classifyActivityRow(b, ctx({ sourceKind: "activity_export", occurrence: 0, sourceRef: `sha256:${"c".repeat(64)}`, rowRef: "L1" }));
  const repeat = classifyActivityRow(a, ctx({ sourceKind: "activity_export", occurrence: 1 }));
  assert.equal(first.rowKey, copy.rowKey, "the same row in another file is the same row");
  assert.equal(first.event.eventId, copy.event.eventId);
  assert.notEqual(repeat.rowKey, first.rowKey, "a genuine repeat is a distinct row");
  assert.equal(repeat.ambiguous, true);
  assert.equal(first.ambiguous, false);
  assert.equal(importEventId("change:ab12cd34"), importEventId("change:ab12cd34"));
  assert.notEqual(importEventId("change:ab12cd34"), importEventId("change:ab12cd35"));
});

test("#21 unit: coverage reports the cutoff, source intervals, gaps and closed uncertainty codes", () => {
  const coverage = computeCoverage({
    cutoff: CUTOFF,
    sources: [
      { sourceKind: "canonical_revision", sourceRef: SOURCE_REF, rowCount: 3, acceptedCount: 2, rejectedCount: 1, duplicateCount: 0, unverifiedCount: 0, ambiguousCount: 0, first: "2026-01-10T00:00:00.000Z", last: "2026-02-10T00:00:00.000Z" },
      { sourceKind: "activity_export", sourceRef: `sha256:${"b".repeat(64)}`, rowCount: 2, acceptedCount: 2, rejectedCount: 0, duplicateCount: 0, unverifiedCount: 1, ambiguousCount: 1, first: "2026-03-01T00:00:00.000Z", last: "2026-04-01T00:00:00.000Z" },
    ],
  });
  assert.equal(coverage.coverageCutoff, CUTOFF);
  assert.equal(coverage.comprehensiveSince, CUTOFF);
  assert.deepEqual(coverage.gaps, [
    { from: null, to: "2026-01-10T00:00:00.000Z", reason: "no_retained_source_before" },
    { from: "2026-02-10T00:00:00.000Z", to: "2026-03-01T00:00:00.000Z", reason: "between_sources" },
    { from: "2026-04-01T00:00:00.000Z", to: CUTOFF, reason: "before_cutoff" },
  ]);
  assert.deepEqual(coverage.uncertainty, ["ambiguous_identical_rows", "identity_unverified_rows", "reads_not_captured", "rejected_rows_present", "rotation_discarded_older_rows"]);
  assert.deepEqual(computeCoverage({ cutoff: CUTOFF, sources: [] }).gaps, [{ from: null, to: CUTOFF, reason: "no_retained_source_before" }]);
  assert.deepEqual(computeCoverage({ cutoff: CUTOFF, sources: [] }).uncertainty, ["no_sources"]);
});

test("#21 unit: accepted, rejected and duplicate counts must reconcile exactly to the source total", () => {
  assert.deepEqual(reconcile({ total: 10, accepted: 6, rejected: 3, duplicate: 1 }), { total: 10, accepted: 6, rejected: 3, duplicate: 1, balanced: true });
  assert.throws(() => reconcile({ total: 10, accepted: 6, rejected: 3, duplicate: 0 }), /reconcile/);
});

test("#21 unit: imported provenance is a closed vocabulary and ordinary audit input cannot forge server fields", () => {
  const good = classifyChangeRow(change(), ctx()).event;
  assert.deepEqual(buildImportedAuditEvent(good), good, "rebuilding a valid imported event is lossless");
  for (const bad of [
    { ...good.provenance, identity: "verified-by-me" },
    { ...good.provenance, note: "synthetic private note" },
    { ...good.provenance, sourceRef: "/srv/clinic/changes.jsonl" },
    { ...good.provenance, importedAt: "now" },
  ]) assert.throws(() => validateImportProvenance(bad), /provenance/i);
  assert.throws(() => buildImportedAuditEvent({ ...good, metadata: { notes: "x" } }), /metadata/i);
  assert.throws(() => buildImportedAuditEvent({ ...good, before: { phone: "555" } }), /imported/i);
  for (const key of ["provenance", "timestamp", "eventId", "sequence", "schemaVersion", "protectedRevisionRef"]) {
    assert.throws(() => validateAuditInput({ action: "patient.update", [key]: key === "provenance" ? good.provenance : "x" }), /Invalid audit event/, key);
  }
});

test("#21 unit (R-3): a stored record ID that an audit scope cannot name is invalid with a value-free message", () => {
  for (const [collection, record] of [["patients", { id: "legacy patient 7", name: "Unit Pet" }], ["visits", { id: "visit/7", patientId: "p-1" }]]) {
    assert.throws(() => validateStoredCollection(collection, [record]), (error) => {
      assert.match(error.message, /identifier is not audit-referenceable/);
      assert.ok(!error.message.includes(record.id));
      return true;
    });
  }
  assert.equal(validateStoredCollection("patients", [{ id: "legacy-ABC" }, { id: "p:0001" }, { id: "P.7_x" }]), true);
});

test("#21 unit: history projection marks imported provenance, legacy attribution and the run's cutoff and gaps", () => {
  const recorded = { ...classifyChangeRow(change(), ctx()).event, sequence: 41 };
  const projected = projectEvent(recorded, "north");
  assert.equal(projected.provenance, "legacy_import");
  assert.equal(projected.timestamp, "2026-03-04T05:06:07.000Z");
  assert.deepEqual(projected.executor, { attribution: "legacy_recorded", type: "staff", id: "vet-7", role: "veterinarian" });
  assert.deepEqual(projected.import, recorded.provenance);
  const unknown = projectEvent({ ...classifyChangeRow(change({ actor: undefined }), ctx()).event, sequence: 42 }, "north");
  assert.deepEqual(unknown.executor, { attribution: "unknown", type: "unknown", id: null, role: null });
  const forged = projectEvent({ ...recorded, provenance: { ...recorded.provenance, identity: "admin" } }, "north");
  assert.equal(forged.provenance, "legacy_import_invalid");
  assert.equal(forged.import, null);
  assert.equal(forged.executor.attribution, "unknown", "an invalid import block never yields an attributed actor");
  const rows = parseCsv(toCsv([projected]));
  assert.deepEqual(JSON.parse(rows[0].import), recorded.provenance);
  assert.equal(rows[0].provenance, "legacy_import");
  noSensitive(rows);
});
