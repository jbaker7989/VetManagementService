// #19 end-to-end: the normal staff entry point (real OIDC authorization-code sign-in, real HTTP socket,
// real SQLite datastore). Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.js";
import { parseCsv } from "../lib/csv.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { call, clinicEnv, serve, signIn } from "./helpers/audit-history.js";

const patients = (count) => Array.from({ length: count }, (_, i) => ({
  id: `p-${String(i + 1).padStart(4, "0")}`, name: `Synthetic Pet ${i + 1}`, species: "cat",
  owner: { name: `Owner ${i + 1}`, phone: `555-030-${String(i).padStart(4, "0")}`, email: `e2e${i + 1}@example.test`, address: `${i + 1} Synthetic Court` },
}));
const json = (response) => JSON.parse(response.body);
const SENSITIVE = ["e2e1@example.test", "e2e2@example.test", "555-030", "Synthetic Court", "555-999-0000", "=HYPERLINK"];

async function deployment(t, { clinicId = "north", subject, temp }) {
  const provider = await startOidcProvider({ subject });
  t.after(() => provider.close());
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv({ clinicId, issuer: provider.issuer }), allowLoopbackOIDCForTests: true }));
  t.after(() => running.close());
  const headers = await signIn(running.base, provider);
  return { base: running.base, headers, get: (route, extra = {}) => call(running.base, route, { headers: { ...headers, ...extra } }) };
}

test("AUD-019 end-to-end: a signed-in admin searches, pages and exports linked history; each read is durably self-audited outside its snapshot", async (t) => {
  const temp = await createTempStore({ patients: patients(3) });
  t.after(() => temp.close());
  const admin = await deployment(t, { subject: "oidc|admin-1", temp });

  assert.equal((await admin.get("/api/patients")).status, 200);
  assert.equal((await admin.get("/api/patients/p-0002/contact")).status, 200);
  // A linked agent workflow commit (initiator, executor and reviewer kept separately; #17 adds causal links).
  const linked = await temp.store.mutatePatient({ id: "p-0002", owner: { phone: "555-999-0000" }, name: "=HYPERLINK(\"x\")" }, {
    source: "chat", runId: "run-e2e-1",
    actor: { type: "system", id: "agent", clinicId: "north", role: "service" },
    initiator: { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" },
    reviewer: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" },
  });

  // Page through the whole snapshot two events at a time.
  const first = await admin.get("/api/audit/history?limit=2", { "X-Clinic-Id": "south" });
  assert.equal(first.status, 200);
  assert.equal(first.headers["cache-control"], "no-store");
  let page = json(first);
  const watermark = page.page.upperWatermark;
  const seen = [...page.items];
  const pageEventCounts = [page.items.length];
  while (page.page.nextCursor) {
    const next = await admin.get(`/api/audit/history?limit=2&cursor=${encodeURIComponent(page.page.nextCursor)}`);
    assert.equal(next.status, 200);
    page = json(next);
    seen.push(...page.items);
    pageEventCounts.push(page.items.length);
  }
  assert.equal(page.page.complete, true);
  const sequences = seen.map((item) => item.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), "deterministic ascending sequence order");
  assert.equal(new Set(sequences).size, sequences.length, "no event repeats across pages");
  assert.ok(sequences.every((sequence) => sequence <= watermark), "the snapshot excludes events written after its upper watermark");
  const stored = (await temp.store.listAuditEvents({ limit: 10000 })).filter((event) => event.sequence <= watermark);
  assert.deepEqual(sequences, stored.map((event) => event.sequence), "pages reconstruct exactly the stored snapshot");
  assert.ok(!seen.some((item) => item.action === "audit_history_read"), "self-audit events of this pagination are not part of its snapshot");
  const update = seen.find((item) => item.eventId === linked.event.eventId);
  assert.deepEqual([update.initiator.id, update.executor.id, update.reviewer.id], ["vet-1", "agent", "admin-1"]);
  const login = seen.find((item) => item.action === "staff_login");
  assert.deepEqual(login.executor, { attribution: "recorded", type: "staff", id: "admin-1", role: "admin" });
  assert.deepEqual(login.initiator, { attribution: "not_recorded" }, "absent links are explicit, never invented");

  // Every page read is durable, attributed to the verified admin and scoped to the events it disclosed.
  const selfAudit = (await temp.store.listAuditEvents({ afterSequence: watermark, limit: 10000 })).filter((event) => event.action === "audit_history_read");
  assert.equal(selfAudit.length, pageEventCounts.length);
  for (const [index, event] of selfAudit.entries()) {
    assert.deepEqual(event.actor, { type: "staff", id: "admin-1", clinicId: "north", role: "admin" });
    assert.equal(event.scope.count, pageEventCounts[index]);
    assert.equal(event.metadata.page.totalCount, watermark);
  }
  assert.deepEqual(selfAudit.flatMap((event) => event.scope.recordIds), seen.map((item) => item.eventId));

  // A new search sees the earlier self-audit; filters narrow by record, actor and outcome.
  const fresh = json(await admin.get("/api/audit/history?action=audit_history_read&limit=100"));
  assert.equal(fresh.items.length, selfAudit.length);
  const byRecord = json(await admin.get("/api/audit/history?recordId=p-0002&outcome=success"));
  assert.deepEqual(byRecord.items.map((item) => item.action).sort(), ["patient.update", "patient_contact_read", "patient_list_read"]);
  const byActor = json(await admin.get("/api/audit/history?actorId=vet-1"));
  assert.deepEqual(byActor.items.map((item) => item.eventId), [linked.event.eventId], "an initiator is searchable as an actor");
  const window = json(await admin.get(`/api/audit/history?from=${encodeURIComponent(linked.event.timestamp)}&to=${encodeURIComponent(linked.event.timestamp)}&action=patient.update`));
  assert.deepEqual(window.items.map((item) => item.eventId), [linked.event.eventId]);

  // Exports: JSON and CSV through the same signed-in session, each durably recorded before the bytes.
  const exportedJson = await admin.get("/api/audit/export?format=json&recordId=p-0002");
  assert.equal(exportedJson.status, 200);
  assert.match(exportedJson.headers["content-disposition"], /^attachment; filename="audit-export-north-0-\d+\.json"$/);
  const exportBody = json(exportedJson);
  assert.equal(exportBody.clinicId, "north");
  assert.equal(exportBody.complete, true);
  assert.equal(exportBody.count, exportBody.events.length);
  assert.ok(exportBody.events.some((item) => item.eventId === linked.event.eventId));
  const exportedCsv = await admin.get("/api/audit/export?format=csv&recordId=p-0002");
  assert.equal(exportedCsv.status, 200);
  const rows = parseCsv(exportedCsv.body);
  assert.equal(rows.length, exportBody.count, "CSV export has the same matching events (the JSON export's own event does not name p-0002)");
  assert.deepEqual(rows.map((row) => row.eventId), exportBody.events.map((item) => item.eventId));
  const updateRow = rows.find((row) => row.eventId === linked.event.eventId);
  assert.deepEqual([updateRow.initiatorId, updateRow.executorId, updateRow.reviewerId, updateRow.runId], ["vet-1", "agent", "admin-1", "run-e2e-1"]);
  for (const response of [first, exportedJson, exportedCsv]) for (const value of SENSITIVE) assert.ok(!response.body.includes(value), value);
  const exports = (await temp.store.listAuditEvents({ afterSequence: watermark, limit: 10000 })).filter((event) => event.action === "audit_history_export");
  assert.deepEqual(exports.map((event) => [event.actor.id, event.metadata.format, event.scope.count]), [
    ["admin-1", "json", exportBody.count], ["admin-1", "csv", rows.length],
  ]);
});

test("AUD-019 end-to-end: veterinarian sessions, cross-clinic cursors and tenant selectors are denied", async (t) => {
  const north = await createTempStore({ patients: patients(2) });
  const south = await createTempStore({ patients: patients(2) });
  t.after(async () => { await north.close(); await south.close(); });
  const southAdmin = await deployment(t, { clinicId: "south", subject: "oidc|admin-1", temp: south });
  const northAdmin = await deployment(t, { subject: "oidc|admin-1", temp: north });
  const northVet = await deployment(t, { subject: "oidc|vet-1", temp: north });

  for (const route of ["/api/audit/history", "/api/audit/export"]) {
    const denied = await northVet.get(route);
    assert.equal(denied.status, 403, `${route}: veterinarians are denied by default`);
    assert.deepEqual(json(denied), { error: "Audit permission required" });
  }

  const southPage = json(await southAdmin.get("/api/audit/history?limit=1"));
  assert.ok(southPage.page.nextCursor);
  const southIds = (await south.store.listAuditEvents()).map((event) => event.eventId);
  const replayed = await northAdmin.get(`/api/audit/history?limit=1&cursor=${encodeURIComponent(southPage.page.nextCursor)}`);
  assert.equal(replayed.status, 400, "a cursor from another clinic is refused");
  assert.deepEqual(Object.keys(json(replayed)), ["error"]);
  for (const query of ["clinicId=south", "clinic=south", "tenantId=south"]) assert.equal((await northAdmin.get(`/api/audit/history?${query}`)).status, 400, query);
  const spoofed = await northAdmin.get("/api/audit/history?limit=100", { "X-Clinic-Id": "south", "X-Vet-Actor": "admin-1" });
  assert.equal(spoofed.status, 200);
  const items = json(spoofed).items;
  assert.ok(items.length > 0 && items.every((item) => item.clinicId === "north"));
  for (const id of southIds) assert.ok(!spoofed.body.includes(id), "no south event is ever disclosed to north");
  const exported = await northAdmin.get("/api/audit/export?format=csv");
  for (const id of southIds) assert.ok(!exported.body.includes(id));

  const anonymous = await call(northAdmin.base, "/api/audit/history", { headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" } });
  assert.equal(anonymous.status, 401);

  const events = await north.store.listAuditEvents({ limit: 10000 });
  const vetDenials = events.filter((event) => ["audit_history_read", "audit_history_export"].includes(event.action) && event.outcome === "denied");
  assert.deepEqual(vetDenials.map((event) => [event.action, event.actor.id, event.actor.role, event.metadata.reason]), [
    ["audit_history_read", "vet-1", "veterinarian", "scope"], ["audit_history_export", "vet-1", "veterinarian", "scope"],
  ]);
  assert.ok(events.some((event) => event.action === "request_rejected" && event.actor.id === "admin-1" && event.metadata.status === 400), "refused cursor/selectors are recorded");
});
