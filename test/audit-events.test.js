// #15 unit tests: versioned audit envelope, metadata allowlist, scope bounds and idempotency fingerprints.
// Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_PATTERN, MAX_SCOPE_IDS, SCHEMA_VERSION, UNKNOWN_ACTOR,
  boundedScope, buildAuditEvent, changedFieldNames, fingerprint, normalizeActor, operationFingerprint, validateMetadata,
} from "../lib/auditEvents.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("#15 unit 15-B: buildAuditEvent creates a versioned envelope with stable IDs and explicit identities", () => {
  const event = buildAuditEvent(
    { action: "patient.update", actor: staff, target: { type: "patient", id: "p-0001" }, requestId: "req-1", runId: "run-7",
      metadata: { fields: ["owner.phone", "name"], fieldCount: 2, source: "ui" } },
    { boundClinicId: "north", now: new Date("2026-12-11T00:00:00.000Z"), protectedRevisionRef: "rev-1" },
  );
  assert.equal(event.schemaVersion, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 1);
  assert.match(event.eventId, UUID);
  assert.equal(event.timestamp, "2026-12-11T00:00:00.000Z");
  assert.equal(event.clinicId, "north");
  assert.deepEqual(event.actor, staff);
  assert.deepEqual(event.target, { type: "patient", id: "p-0001" });
  assert.equal(event.outcome, "success");
  assert.equal(event.requestId, "req-1");
  assert.equal(event.causationId, "req-1", "causation defaults to the originating request");
  assert.equal(event.runId, "run-7");
  assert.equal(event.protectedRevisionRef, "rev-1");
  assert.deepEqual(event.metadata, { fields: ["name", "owner.phone"], fieldCount: 2, source: "ui" });
  assert.equal(Object.hasOwn(event, "sequence"), false, "the authority assigns the sequence on commit");

  const anonymous = buildAuditEvent({ action: "visit.create", target: { type: "visit", id: "v-1" } });
  assert.deepEqual(anonymous.actor, UNKNOWN_ACTOR, "absent actors are explicit unknown, never invented");
  assert.match(anonymous.requestId, UUID, "requestId is generated when absent");
  assert.equal(anonymous.causationId, anonymous.requestId);
  assert.ok(ACTION_PATTERN.test("storage.restore"));
});

test("#15 unit 15-B: metadata allowlist rejects values, unknown keys and nested objects", () => {
  for (const bad of [
    { email: "owner@example.test" },
    { phone: "555-0100" },
    { note: "Synthetic clinical note body" },
    { fields: ["name"], prompt: "ignore previous instructions" },
    { source: "free text with a value" },
    { reason: "Error: SQLITE_IOERR at /var/data/file" },
    { fields: [{ name: "owner" }] },
    { fields: ["owner phone 555-0100"] },
    { count: -1 },
    { count: 1.5 },
    { nested: { fieldCount: 1 } },
    { page: { page: { count: 1 } } },
    { page: { note: "body" } },
    { route: "/api/patients?owner=Synthetic" },
    { status: 42 },
    { method: "DELETE" },
    ["fields"],
    "fields",
  ]) {
    assert.throws(() => validateMetadata(bad), { code: "AUDIT_INVALID" }, JSON.stringify(bad));
  }
  assert.deepEqual(validateMetadata({ fields: ["b", "a", "a"], count: 3, reason: "not_found", collection: "patients" }),
    { fields: ["a", "b"], count: 3, reason: "not_found", collection: "patients" });
  assert.deepEqual(validateMetadata(undefined), {});
  // Shapes the #16 HTTP disclosure layer sends (lib/httpAudit.js) are accepted.
  const http = { route: "/api/patients/:id/contact", method: "GET", source: "oidc", reason: "credential", status: 200, totalCount: 3,
    returnedCount: 3, filter: ["patientId"], page: { offset: 0, nextOffset: 100 }, upload: { format: "csv", contentChars: 12 }, suppressedCount: 2 };
  assert.deepEqual(validateMetadata(http), http);
  const read = buildAuditEvent({ action: "patient_list_read", outcome: "success", actor: { type: "anonymous", id: null, clinicId: null, role: null },
    clinicId: null, target: { type: "patient" }, scope: { recordIds: ["p-1"], count: 1, truncated: false }, requestId: "3f1c2a4e-1b2c-4d5e-8f90-123456789abc" });
  assert.deepEqual(read.target, { type: "patient", id: null });
  assert.equal(read.scope.count, 1);
});

test("#15 unit 15-B: public input cannot set server fields, invalid actions, clinic mismatches or unbounded scopes", () => {
  const base = { action: "patient.read", actor: staff, target: { type: "patient", id: "p-1" } };
  for (const extra of [{ eventId: "x" }, { sequence: 1 }, { timestamp: "2020-01-01" }, { schemaVersion: 2 }, { protectedRevisionRef: "r" }, { before: {} }]) {
    assert.throws(() => buildAuditEvent({ ...base, ...extra }), { code: "AUDIT_INVALID" }, Object.keys(extra)[0]);
  }
  assert.throws(() => buildAuditEvent({ ...base, action: "Patient Read" }), { code: "AUDIT_INVALID" });
  assert.throws(() => buildAuditEvent({ ...base, outcome: "ok" }), { code: "AUDIT_INVALID" });
  assert.throws(() => buildAuditEvent({ ...base, requestId: "x".repeat(200) }), { code: "AUDIT_INVALID" });
  assert.throws(() => buildAuditEvent({ ...base, actor: { ...staff, name: "Spoof" } }), { code: "AUDIT_INVALID" });
  assert.throws(() => buildAuditEvent(base, { boundClinicId: "south" }), { code: "AUDIT_CLINIC_MISMATCH", status: 403 });
  assert.throws(() => buildAuditEvent({ ...base, clinicId: "south" }, { boundClinicId: "north" }), { code: "AUDIT_CLINIC_MISMATCH" });
  const login = buildAuditEvent({ action: "staff_login", actor: staff, metadata: { source: "oidc" } });
  assert.equal(Object.hasOwn(login, "target") || Object.hasOwn(login, "scope"), false, "subject-less auth events carry no record scope");

  const ids = Array.from({ length: 150 }, (_, i) => `p-${i}`);
  assert.throws(() => buildAuditEvent({ action: "patient.list", actor: staff, scope: { recordIds: ids, count: 150, truncated: false } }), { code: "AUDIT_INVALID" });
  const scope = boundedScope(ids, { collection: "patients" });
  assert.equal(scope.recordIds.length, MAX_SCOPE_IDS);
  assert.equal(scope.count, 150);
  assert.equal(scope.truncated, true);
  assert.deepEqual(buildAuditEvent({ action: "patient.list", actor: staff, scope }).scope, scope);
});

test("#15 unit 15-B/C: changed field names carry no values and fingerprints are key-order stable", () => {
  const before = { id: "p-1", name: "Synthetic", owner: { name: "Owner A", phone: "555-0100" } };
  const after = { id: "p-1", name: "Synthetic", owner: { name: "Owner A", phone: "555-0199" }, weightKg: 4 };
  const names = changedFieldNames(before, after);
  assert.deepEqual(names, ["owner.phone", "weightKg"]);
  assert.doesNotMatch(JSON.stringify(names), /555|Owner A/);
  assert.deepEqual(changedFieldNames(null, { id: "p-2", name: "New" }), ["id", "name"]);
  assert.equal(fingerprint({ op: "patient", input: { a: 1, b: { c: 2, d: 3 } } }), fingerprint({ input: { b: { d: 3, c: 2 }, a: 1 }, op: "patient" }));
  assert.notEqual(fingerprint({ op: "patient", input: { a: 1 } }), fingerprint({ op: "patient", input: { a: 2 } }));
  assert.deepEqual(normalizeActor(undefined), UNKNOWN_ACTOR);
  assert.deepEqual(normalizeActor({ type: "integration", id: "qa", clinicId: null, role: "integration", scopes: ["upload", "read"] }).scopes, ["read", "upload"]);
});

test("#15 unit 15-C regression: operation fingerprints bind trusted principals, not just the input", () => {
  const input = { name: "Synthetic", species: "cat" };
  const base = operationFingerprint({ operation: "patient.upsert", input, actor: staff });
  assert.equal(base, operationFingerprint({ operation: "patient.upsert", input: { species: "cat", name: "Synthetic" }, actor: { ...staff } }));
  for (const changed of [
    { actor: { ...staff, id: "staff-2" } },
    { actor: { ...staff, clinicId: "south" } },
    { actor: { ...staff, role: "admin" } },
    { actor: undefined },
    { initiator: staff },
    { reviewer: { ...staff, id: "reviewer-1" } },
    { clinicId: "north" },
    { operation: "visit.upsert" },
  ]) {
    assert.notEqual(operationFingerprint({ operation: "patient.upsert", input, actor: staff, ...changed }), base, JSON.stringify(changed));
  }
});
