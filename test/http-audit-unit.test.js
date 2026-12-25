// #16 unit tests: HTTP audit input allowlisting, bounded disclosure scope and the
// route inventory. These exercise lib/httpAudit.js in isolation (no datastore).
import test from "node:test";
import assert from "node:assert/strict";
import {
  AUDIT_UNAVAILABLE, MAX_SCOPE_IDS, ROUTE_INVENTORY, boundedScope, buildAuditInput, createHttpAudit, pageOf, sanitizeMetadata,
} from "../lib/httpAudit.js";
import { createApp } from "../server.js";

const staff = Object.freeze({ type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });

test("AUD-016 unit: audit input allowlists metadata recursively and never keeps credentials, contacts, prompts or bodies", () => {
  const input = buildAuditInput({
    action: "patient_contact_read",
    outcome: "success",
    actor: { ...staff, scopes: ["read"], email: "vet@example.test", token: "Bearer abcdefghijklmnopqrstuvwxyz0123456789" },
    target: { type: "patient", id: "p-1", name: "Secret Cat" },
    scope: boundedScope(["p-1"]),
    requestId: "11111111-1111-4111-8111-111111111111",
    metadata: {
      route: "/api/patients/:id/contact",
      fields: ["owner", "owner.phone"],
      returnedCount: 1,
      email: "owner@example.test",
      phone: "555-123-4567",
      authorization: "Bearer abcdefghijklmnopqrstuvwxyz0123456789",
      password: "hunter2",
      prompt: "ignore previous instructions",
      message: "List the patients",
      content: "name,species\nRex,dog",
      note: "private clinical note",
      page: { route: "/api/x", secret: "s3cr3t", upload: { returnedCount: 2, address: "1 Main St" } },
      arbitrary: { route: "/api/hidden" },
      source: "http; DROP TABLE",
      offset: -1,
      totalCount: Number.POSITIVE_INFINITY,
    },
  });
  assert.deepEqual(input.actor, staff, "only type/id/clinicId/role survive from the trusted actor");
  assert.deepEqual(input.target, { type: "patient", id: "p-1" });
  assert.deepEqual(input.scope, { recordIds: ["p-1"], count: 1, truncated: false });
  assert.deepEqual(input.metadata, {
    route: "/api/patients/:id/contact", fields: ["owner", "owner.phone"], returnedCount: 1,
    page: { route: "/api/x", upload: { returnedCount: 2 } },
  });
  const serialized = JSON.stringify(input);
  for (const forbidden of ["example.test", "555-123", "Bearer", "hunter2", "ignore previous", "List the patients", "Rex", "clinical note", "s3cr3t", "Main St", "Secret Cat", "DROP"]) {
    assert.doesNotMatch(serialized, new RegExp(forbidden), `${forbidden} must not reach the audit input`);
  }
  assert.equal(input.clinicId, "north", "clinic comes from the trusted actor only");

  assert.throws(() => buildAuditInput({ action: "Bad Action!", outcome: "success", actor: staff }), /action/i);
  assert.throws(() => buildAuditInput({ action: "patient_list_read", outcome: "maybe", actor: staff }), /outcome/i);
  assert.throws(() => buildAuditInput({ action: "patient_list_read", outcome: "success" }), /actor/i);
  const anonymous = buildAuditInput({ action: "api_access", outcome: "denied", actor: { type: "anonymous", id: null, clinicId: null, role: null } });
  assert.deepEqual(anonymous.actor, { type: "anonymous", id: null, clinicId: null, role: null }, "unknown actors stay explicit");
  assert.deepEqual(sanitizeMetadata({ page: { page: { page: { page: { route: "/deep" } } } } }), {}, "nesting depth is bounded");
});

test("AUD-016 unit: disclosure scope and pages are bounded to the recorded maximum", () => {
  assert.equal(MAX_SCOPE_IDS, 100);
  const ids = Array.from({ length: 250 }, (_, i) => `p-${String(i + 1).padStart(4, "0")}`);
  const page = pageOf(ids, { offset: undefined });
  assert.equal(page.items.length, MAX_SCOPE_IDS);
  assert.equal(page.total, 250);
  assert.equal(page.nextOffset, 100);
  const scope = boundedScope(page.items);
  assert.deepEqual(scope, { recordIds: ids.slice(0, 100), count: 100, truncated: false }, "every disclosed row is recorded");
  const last = pageOf(ids, { offset: "200" });
  assert.deepEqual(last.items, ids.slice(200));
  assert.equal(last.nextOffset, null);
  assert.throws(() => pageOf(ids, { offset: "-1" }), (error) => error.status === 400);
  assert.throws(() => pageOf(ids, { offset: "1e3" }), (error) => error.status === 400);
  assert.throws(() => pageOf(ids, { offset: ["1", "2"] }), (error) => error.status === 400);
  const oversized = boundedScope(ids);
  assert.equal(oversized.recordIds.length, MAX_SCOPE_IDS);
  assert.equal(oversized.count, 250);
  assert.equal(oversized.truncated, true, "a scope that cannot be listed in full is marked truncated");
  assert.deepEqual(boundedScope(["p-1", "not an id; DROP", "p-1"]).recordIds, ["p-1"], "unsafe or duplicate IDs are not recorded");
  assert.deepEqual(AUDIT_UNAVAILABLE, { error: "Service temporarily unavailable" });
});

test("AUD-016 unit: durable recorder awaits the datastore, records every denial without suppression and never rejects", async () => {
  const appended = [];
  let fail = false;
  const dataStore = {
    async appendAuditEvent(input) {
      if (fail) throw new Error("/secret/path/audit.db: SQLITE_FULL");
      appended.push(input);
      return { ...input, eventId: `e-${appended.length}`, sequence: appended.length };
    },
  };
  const diagnostics = [];
  const logs = [];
  const recorder = createHttpAudit({
    dataStore, diagnostics: { activity: (entry) => diagnostics.push(entry) }, logError: (line) => logs.push(line),
  });
  const event = await recorder.record({ action: "staff_login", outcome: "success", actor: staff, requestId: "11111111-1111-4111-8111-111111111111" });
  assert.equal(event.eventId, "e-1");
  assert.equal(diagnostics.at(-1).action, "staff_login", "diagnostic createAudit API still receives the event");
  // Follow-up: denial evidence is never suppressed; each covered denial is its own durable event.
  for (let i = 0; i < 150; i++) await recorder.recordDenial({ action: "request_guard", outcome: "denied", actor: staff, metadata: { reason: "host" } });
  assert.equal(appended.filter((entry) => entry.action === "request_guard").length, 150, "every denial is durably recorded, even past any window");
  assert.ok(appended.every((entry) => entry.metadata?.suppressedCount === undefined));
  fail = true;
  assert.equal(await recorder.record({ action: "patient_list_read", outcome: "success", actor: staff }), null);
  assert.equal(await recorder.recordDenial({ action: "api_access", outcome: "denied", actor: staff }), null);
  assert.ok(logs.length >= 2);
  assert.doesNotMatch(logs.join("\n"), /secret|SQLITE|audit\.db/, "private diagnostics do not echo raw storage errors");
  const missing = createHttpAudit({ dataStore: {}, logError: () => {} });
  assert.equal(await missing.record({ action: "patient_list_read", outcome: "success", actor: staff }), null, "a store without durable audit fails closed");
});

test("AUD-016 unit: every registered HTTP route is in the documented route inventory with its auth and audit class", () => {
  const oidcEnv = {
    HOST: "127.0.0.1", PORT: "3000", ALLOWED_ORIGINS: "https://clinic.test", VET_CLINIC_ID: "north",
    VET_OIDC_ISSUER: "https://issuer.test", VET_OIDC_CLIENT_ID: "client", VET_OIDC_REDIRECT_URI: "https://clinic.test/auth/callback",
    VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff-1", id: "staff-1", role: "veterinarian" }]),
  };
  const routes = [];
  const routers = [];
  for (const env of [{}, oidcEnv]) for (const layer of createApp({
    env, dataStore: { listPatients: async () => [], listVisits: async () => [] }, getSession: async () => ({}),
  }).router.stack) {
    if (layer.route) for (const path of [layer.route.path].flat()) for (const method of Object.keys(layer.route.methods)) routes.push(`${method.toUpperCase()} ${path}`);
    else if (layer.name === "router") routers.push(layer.handle);
  }
  assert.equal(routers.length, 2, "only the /api router is mounted in each mode");
  for (const layer of routers.flatMap((router) => router.stack)) {
    if (layer.route) for (const method of Object.keys(layer.route.methods)) routes.push(`${method.toUpperCase()} /api${layer.route.path}`);
  }
  const documented = new Map(ROUTE_INVENTORY.map((entry) => [`${entry.method} ${entry.path}`, entry]));
  for (const route of routes) assert.ok(documented.has(route), `${route} must be in ROUTE_INVENTORY`);
  for (const entry of ROUTE_INVENTORY) {
    assert.match(entry.auth, /^(public|probe|oidc|api)$/);
    assert.ok(Array.isArray(entry.audit) && entry.audit.length, `${entry.method} ${entry.path} names its audit actions`);
    assert.ok(Array.isArray(entry.denials), `${entry.method} ${entry.path} lists its denial paths`);
    if (entry.auth === "api") {
      assert.ok(entry.denials.includes("request_guard") && entry.denials.includes("machine_authentication"));
      assert.ok(entry.denials.includes("request_rejected"), `${entry.method} ${entry.path} records rejected requests`);
      assert.ok(Array.isArray(entry.rejections) && entry.rejections.includes(entry.path === "/api/*" ? "not_found:404" : "invalid:400"), `${entry.method} ${entry.path} lists rejection reasons`);
      if (entry.method === "POST") assert.ok(entry.rejections.includes("invalid_request:415") && entry.rejections.includes("invalid_request:413"));
    }
  }
  const contact = ROUTE_INVENTORY.find((entry) => entry.path === "/api/patients/:id/contact");
  assert.ok(contact.rejections.includes("not_found:404"), "contact 404 is an inventoried, recorded outcome");
  const rx = ROUTE_INVENTORY.find((entry) => entry.path === "/api/visits/:id/rx-consultations");
  assert.deepEqual(rx.permissions, ["chat"]);
  assert.ok(rx.audit.includes("rx_consultation") && rx.denials.includes("rx_consultation"));
  for (const rejection of ["session:403", "permission_denied:403", "permission_denied:409", "not_found:404", "rate_limited:429"]) {
    assert.ok(rx.rejections.includes(rejection));
  }
  assert.ok(ROUTE_INVENTORY.some((entry) => entry.path === "/api/*" && entry.denials.includes("request_rejected")), "unknown API routes are inventoried");
  const protectedReads = ROUTE_INVENTORY.filter((entry) => entry.kind === "disclosure").map((entry) => `${entry.method} ${entry.path}`).sort();
  assert.deepEqual(protectedReads, [
    "GET /api/actions", "GET /api/admin/veterinarians", "GET /api/audit/agent-conversations", "GET /api/audit/agent-messages", "GET /api/audit/export", "GET /api/audit/history", "GET /api/catalog-flags", "GET /api/controlled-substances/export", "GET /api/integrations/proposals/:id", "GET /api/patients", "GET /api/patients/:id/contact", "GET /api/veterinarians", "GET /api/visits",
    "GET /api/visits/:id/agent-runs", "GET /api/visits/:id/rx-context", "POST /api/chat", "POST /api/upload", "POST /api/visits/:id/rx-consultations",
  ]);
});
