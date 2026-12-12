import test from "node:test";
import assert from "node:assert/strict";
import { createClinicIdentity } from "../lib/clinicIdentity.js";
import { createAudit } from "../lib/audit.js";

const config = (staff = [{ sub: "oidc|staff-1", id: "staff-1", role: "veterinarian" }]) => createClinicIdentity({
  VET_CLINIC_ID: "north", VET_STAFF_MEMBERS: JSON.stringify(staff),
});

test("AUD-001 identity resolves OIDC subject from server-side clinic membership", () => {
  const identity = config();
  assert.deepEqual(identity.staff("oidc|staff-1"), { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
  assert.equal(identity.staff("oidc|unknown"), null);
});

test("AUD-001 identity keeps machine, service and anonymous actors distinct", () => {
  const identity = config([]);
  assert.deepEqual(identity.machine({ id: "scheduler", permissions: new Set(["read", "upload"]) }), {
    type: "integration", id: "scheduler", clinicId: "north", role: "integration", scopes: ["read", "upload"],
  });
  assert.deepEqual(identity.system("backup"), { type: "system", id: "backup", clinicId: "north", role: "service" });
  assert.deepEqual(identity.anonymous(), { type: "anonymous", id: null, clinicId: "north", role: null });
});

test("AUD-001 system activity records a stable service actor without relying on request data", () => {
  const entries = [];
  const audit = createAudit({ sink: (entry) => entries.push(entry) });
  const actor = config([]).system("backup");
  audit.systemEvent({ action: "scheduled_backup", outcome: "success", actor });
  assert.deepEqual(entries[0], {
    ts: entries[0].ts, level: "info", event: "system_activity", action: "scheduled_backup", outcome: "success", actor,
  });
});

test("AUD-001 rejects duplicated subjects, mismatched clinics, and untrusted roles", () => {
  assert.throws(() => config([
    { sub: "same", id: "staff-1", role: "staff" }, { sub: "same", id: "staff-2", role: "admin" },
  ]), /VET_STAFF_MEMBERS/);
  assert.throws(() => config([
    { sub: "subject-1", id: "staff-1", role: "staff" }, { sub: "subject-2", id: "staff-1", role: "admin" },
  ]), /VET_STAFF_MEMBERS/);
  assert.throws(() => config([{ sub: "s", id: "staff-1", role: "owner", clinicId: "south" }]), /VET_STAFF_MEMBERS/);
  assert.throws(() => createClinicIdentity({ VET_CLINIC_ID: "north/../../south" }), /VET_CLINIC_ID/);
});
