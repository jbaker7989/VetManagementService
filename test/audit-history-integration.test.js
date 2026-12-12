// #19 real-boundary integration tests: the actual HTTP API over a real socket and the REAL createStore
// SQLite datastore (no mocked storage). Synthetic fixtures only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createApp } from "../server.js";
import { createStore, AUTHORITY_FILE } from "../lib/store.js";
import { buildAuditEvent } from "../lib/auditEvents.js";
import { createTempStore, startTestApp } from "./helpers/app.js";
import { TOKENS, call, clinicEnv, machine, seedAuditRows, serve, systemActor } from "./helpers/audit-history.js";

const patients = (count) => Array.from({ length: count }, (_, i) => ({
  id: `p-${String(i + 1).padStart(4, "0")}`, name: `Synthetic Pet ${i + 1}`, species: "dog",
  owner: { name: `Owner ${i + 1}`, phone: `555-020-${String(i).padStart(4, "0")}`, email: `history${i + 1}@example.test`, address: `${i + 1} Synthetic Lane` },
}));
const json = (response) => JSON.parse(response.body);
const UNAVAILABLE = JSON.stringify({ error: "Service temporarily unavailable" });

async function clinicApp(t, { seed = 2 } = {}) {
  const temp = await createTempStore({ patients: patients(seed) });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv() }));
  t.after(async () => { await running.close(); await temp.close(); });
  // A first ordinary read binds the clinic volume and creates real history.
  assert.equal((await call(running.base, "/api/patients", { headers: machine(TOKENS.read) })).status, 200);
  return { temp, running };
}

test("AUD-019 integration: audit scopes are explicit; ordinary read, wrong audit scope, anonymous and selectors are refused and persisted", async (t) => {
  const { temp, running } = await clinicApp(t);
  const get = (route, token, headers = {}) => call(running.base, route, { headers: token ? { ...machine(token), ...headers } : headers });

  for (const route of ["/api/audit/history", "/api/audit/export"]) {
    const denied = await get(route, TOKENS.read);
    assert.equal(denied.status, 403, `${route}: ordinary read scope is not audit permission`);
    assert.deepEqual(json(denied), { error: "Request not allowed" });
    assert.equal(denied.headers["cache-control"], "no-store");
  }
  assert.equal((await get("/api/audit/export", TOKENS.auditRead)).status, 403, "audit-read does not grant export");
  assert.equal((await get("/api/audit/history", TOKENS.auditExport)).status, 403, "audit-export does not grant search");
  const noLogin = await call(running.base, "/api/audit/history", { headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" } });
  assert.equal(noLogin.status, 401, "no staff session and no machine credential");

  const allowed = await get("/api/audit/history", TOKENS.auditRead, { "X-Clinic-Id": "south", "X-Vet-Actor": "admin-1" });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers["cache-control"], "no-store");
  assert.match(allowed.headers["content-type"], /^application\/json/);
  const body = json(allowed);
  assert.equal(body.clinicId, "north", "spoofed headers never select the tenant");
  assert.ok(body.items.length >= 1);
  assert.ok(body.items.every((item) => item.clinicId === "north" || item.clinicProvenance === "unbound_legacy"));
  for (const query of ["clinicId=south", "tenant=south", "limit=1000", "from=not-a-time", "outcome=ok", "action=a&action=b"]) {
    const refused = await get(`/api/audit/history?${query}`, TOKENS.auditRead);
    assert.equal(refused.status, 400, query);
    assert.doesNotMatch(refused.body, /south|not-a-time|stack|sqlite/i, `${query}: error does not echo input or internals`);
    assert.deepEqual(Object.keys(json(refused)), ["error"]);
  }
  const exported = await get("/api/audit/export", TOKENS.auditExport);
  assert.equal(exported.status, 200);

  // Local anonymous mode (no clinic, no OIDC) never gains audit history permission.
  const local = await startTestApp({ patients: patients(1) });
  t.after(() => local.close());
  for (const route of ["/api/audit/history", "/api/audit/export"]) {
    const anonymous = await local.fetch(route);
    assert.equal(anonymous.status, 403, `${route}: anonymous local use is denied`);
    assert.deepEqual(await anonymous.json(), { error: "Audit permission required" });
  }

  await running.close();
  const events = await createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath }).listAuditEvents();
  const scopeDenials = events.filter((e) => e.action === "request_guard" && e.outcome === "denied" && e.metadata.reason === "scope");
  assert.deepEqual(scopeDenials.map((e) => e.actor.id), ["reader", "reader", "auditor", "exporter"], "every machine scope denial is durable with its trusted identity");
  const reads = events.filter((e) => e.action === "audit_history_read" && e.outcome === "success");
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].actor, { type: "integration", id: "auditor", clinicId: "north", role: "integration" });
  assert.deepEqual(reads[0].scope.recordIds, body.items.map((item) => item.eventId), "the read records exactly which events it disclosed");
  const rejected = events.filter((e) => e.action === "request_rejected" && e.metadata.reason === "invalid" && e.metadata.status === 400);
  assert.equal(rejected.length, 6, "invalid filters are recorded refusals");
  assert.equal(events.filter((e) => e.action === "audit_history_export" && e.outcome === "success").length, 1);
  const localEvents = await local.store.listAuditEvents();
  const anonymousDenials = localEvents.filter((e) => ["audit_history_read", "audit_history_export"].includes(e.action));
  assert.deepEqual(anonymousDenials.map((e) => [e.action, e.outcome, e.actor.type, e.metadata.reason, e.metadata.status]), [
    ["audit_history_read", "denied", "anonymous", "scope", 403], ["audit_history_export", "denied", "anonymous", "scope", 403],
  ]);
});

test("AUD-019 integration: a real SQLite audit capture outage returns a generic 503 with no history bytes", async (t) => {
  const { temp, running } = await clinicApp(t);
  const baseline = await call(running.base, "/api/audit/history", { headers: machine(TOKENS.auditRead) });
  assert.equal(baseline.status, 200);
  const disclosedIds = json(baseline).items.map((item) => item.eventId);
  assert.ok(disclosedIds.length >= 2);

  const { DatabaseSync } = await import("node:sqlite");
  const holder = new DatabaseSync(path.join(path.dirname(temp.patientsPath), AUTHORITY_FILE));
  holder.exec("BEGIN EXCLUSIVE");
  let released = false;
  const release = () => { if (!released) { released = true; holder.exec("ROLLBACK"); holder.close(); } };
  t.after(release);
  for (const route of ["/api/audit/history", "/api/audit/export", "/api/audit/export?format=csv"]) {
    const token = route.includes("export") ? TOKENS.auditExport : TOKENS.auditRead;
    const blocked = await call(running.base, route, { headers: machine(token) });
    assert.equal(blocked.status, 503, route);
    assert.equal(blocked.body, UNAVAILABLE, `${route}: generic body only`);
    assert.equal(blocked.headers["cache-control"], "no-store");
    assert.equal(blocked.headers["content-disposition"], undefined, `${route}: no attachment was started`);
    for (const id of disclosedIds) assert.ok(!blocked.body.includes(id));
  }
  release();
  const events = await temp.store.listAuditEvents();
  assert.equal(events.filter((e) => e.action === "audit_history_read" && e.outcome === "success").length, 1, "only the baseline read is recorded");
  assert.equal(events.filter((e) => e.action === "audit_history_export" && e.outcome === "success").length, 0, "no export was recorded or sent");
  const recovered = await call(running.base, "/api/audit/history", { headers: machine(TOKENS.auditRead) });
  assert.equal(recovered.status, 200, "the boundary recovers once audit capture is available");
});

test("AUD-019 integration: scans over 10000 events page with progress cursors even with zero matches, and over-limit exports are refused whole", async (t) => {
  const { temp, running } = await clinicApp(t);
  const [first] = await temp.store.listAuditEvents({ limit: 1 });
  const rows = Array.from({ length: 10500 }, (_, i) => ({
    boundClinicId: "north",
    input: { action: "seed.read", outcome: "success", actor: i === 5 || i === 10400 ? { ...systemActor(), id: "needle-1" } : systemActor(), metadata: { source: "test" } },
  }));
  await seedAuditRows(temp, rows);
  const lastSeed = (await temp.store.getAuditHealth()).lastSequence;
  assert.ok(lastSeed >= 10500 + first.sequence);
  const history = (query, token = TOKENS.auditRead) => call(running.base, `/api/audit/history?${query}`, { headers: machine(token) });

  // Zero matches inside the scan budget still returns progress, never an empty "complete" claim.
  let page = json(await history("actorId=nobody&limit=100"));
  assert.deepEqual(page.items, []);
  assert.equal(page.page.scannedCount, 10000);
  assert.equal(page.page.complete, false);
  assert.ok(page.page.nextCursor, "progress cursor is returned even with no matches");
  assert.equal(page.page.upperWatermark, lastSeed, "snapshot watermark is the history before this request's own audit event");
  const watermark = page.page.upperWatermark;
  let pages = 1;
  while (page.page.nextCursor) {
    page = json(await history(`actorId=nobody&limit=100&cursor=${page.page.nextCursor}`));
    pages += 1;
    assert.equal(page.page.upperWatermark, watermark, "the watermark is fixed for the whole pagination");
    assert.ok(page.page.scannedCount <= 10000);
  }
  assert.equal(pages, 2);
  assert.equal(page.page.complete, true);
  assert.equal(page.page.scannedThroughSequence, watermark);

  // Matches spread across the budget: each is found once, in order, without skipping or repeating.
  const needles = [];
  page = json(await history("actorId=needle-1&limit=100"));
  needles.push(...page.items);
  assert.equal(page.page.complete, false, "a page with fewer matches than the limit is not mistaken for the whole history");
  page = json(await history(`actorId=needle-1&limit=100&cursor=${page.page.nextCursor}`));
  needles.push(...page.items);
  assert.equal(page.page.complete, true);
  assert.deepEqual(needles.map((item) => item.executor.id), ["needle-1", "needle-1"]);
  assert.ok(needles[0].sequence < needles[1].sequence);

  // Repeating a cursor is deterministic; changing filters under a cursor is refused.
  const start = json(await history("action=seed.read&limit=3"));
  const again = json(await history("action=seed.read&limit=3"));
  assert.deepEqual(start.items.map((i) => i.eventId), again.items.map((i) => i.eventId));
  const next1 = json(await history(`action=seed.read&limit=3&cursor=${start.page.nextCursor}`));
  const next2 = json(await history(`action=seed.read&limit=3&cursor=${start.page.nextCursor}`));
  assert.deepEqual(next1.items.map((i) => i.eventId), next2.items.map((i) => i.eventId));
  assert.equal((await history(`action=patient_list_read&limit=3&cursor=${start.page.nextCursor}`)).status, 400);

  // Exports never return a partial history: over the scan budget or match cap they are refused whole.
  const exportCall = (query) => call(running.base, `/api/audit/export?${query}`, { headers: machine(TOKENS.auditExport) });
  for (const query of ["format=json", "format=csv&actorId=nobody", `action=seed.read&throughSequence=${first.sequence + 1500}`]) {
    const refused = await exportCall(query);
    assert.equal(refused.status, 413, query);
    assert.deepEqual(Object.keys(json(refused)), ["error"]);
    assert.match(json(refused).error, /narrow/i, "safe guidance");
    assert.equal(refused.headers["content-disposition"], undefined);
  }
  assert.equal((await exportCall(`throughSequence=${lastSeed + 100000}`)).status, 400, "a window past the stored history is invalid");

  const after = first.sequence + 100;
  const csv = await exportCall(`format=csv&action=seed.read&afterSequence=${after}&throughSequence=${after + 500}`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers["content-type"], /^text\/csv; charset=utf-8/);
  assert.match(csv.headers["content-disposition"], /^attachment; filename="audit-export-north-\d+-\d+\.csv"$/);
  assert.equal(csv.headers["x-content-type-options"], "nosniff");
  assert.equal(csv.headers["cache-control"], "no-store");
  const lines = csv.body.split("\r\n");
  assert.equal(lines.length, 502, "header + 500 rows + trailing CRLF");

  const events = await temp.store.listAuditEvents({ afterSequence: lastSeed, limit: 10000 });
  const exports = events.filter((e) => e.action === "audit_history_export");
  assert.equal(exports.length, 1, "only the successful export is recorded as an export");
  assert.equal(exports[0].scope.count, 500);
  assert.equal(exports[0].scope.recordIds.length, 100);
  assert.equal(exports[0].scope.truncated, true);
  assert.equal(exports[0].metadata.format, "csv");
  assert.deepEqual(exports[0].metadata.filter, ["action"]);
  assert.ok(exports[0].sequence > lastSeed, "the export's own event is after its window");
  const tooLarge = events.filter((e) => e.action === "request_rejected" && e.metadata.reason === "invalid_request" && e.metadata.status === 413);
  assert.equal(tooLarge.length, 3, "each refused export is a recorded rejection");
  const reads = events.filter((e) => e.action === "audit_history_read" && e.outcome === "success");
  assert.ok(reads.some((e) => e.metadata.page.recordCount === 10000 && e.scope.count === 0), "zero-match progress reads are still recorded with their scan size");
});

test("AUD-019 integration: copied foreign-clinic rows never appear, unbound legacy rows are marked and protected values stay out", async (t) => {
  const { temp, running } = await clinicApp(t);
  const linked = await temp.store.mutatePatient({ id: "p-0002", owner: { phone: "555-777-0000", email: "changed@example.test" } }, {
    source: "chat", requestId: "11111111-1111-4111-8111-111111111111", runId: "run-synthetic-1",
    actor: { type: "system", id: "agent", clinicId: "north", role: "service" },
    initiator: { type: "staff", id: "vet-1", clinicId: "north", role: "veterinarian" },
    reviewer: { type: "staff", id: "admin-1", clinicId: "north", role: "admin" },
  });
  const foreign = buildAuditEvent({ action: "patient_contact_read", outcome: "success", actor: systemActor("south"), target: { type: "patient", id: "p-0002" } }, { boundClinicId: "south" });
  const unbound = buildAuditEvent({ action: "storage.migrate", outcome: "success", target: { type: "storage", id: "legacy-json" } }, { boundClinicId: null });
  await seedAuditRows(temp, [
    { raw: foreign },
    { raw: unbound },
    { raw: { eventId: "legacy-row-1", requestId: "legacy-row-1", action: "legacy_change", actor: "Dr Synthetic Legacy", note: "Synthetic legacy note", target: { type: "patient", id: "p-0002" } } },
  ]);
  const page = await call(running.base, "/api/audit/history?limit=100", { headers: machine(TOKENS.auditRead) });
  assert.equal(page.status, 200);
  const items = json(page).items;
  assert.ok(!items.some((item) => item.eventId === foreign.eventId), "a foreign clinic row in a copied authority is never disclosed");
  assert.equal(items.find((item) => item.eventId === unbound.eventId).clinicProvenance, "unbound_legacy");
  const legacy = items.find((item) => item.eventId === "legacy-row-1");
  assert.equal(legacy.provenance, "legacy");
  assert.deepEqual(legacy.executor, { attribution: "unknown", type: "unknown", id: null, role: null });
  const update = items.find((item) => item.eventId === linked.event.eventId);
  assert.deepEqual(update.executor, { attribution: "recorded", type: "system", id: "agent", role: "service" });
  assert.deepEqual(update.initiator, { attribution: "recorded", type: "staff", id: "vet-1", role: "veterinarian" });
  assert.deepEqual(update.reviewer, { attribution: "recorded", type: "staff", id: "admin-1", role: "admin" });
  assert.equal(update.runId, "run-synthetic-1");
  for (const leaked of ["555-777-0000", "changed@example.test", "history2@example.test", "Synthetic Lane", "Dr Synthetic Legacy", "Synthetic legacy note", linked.event.protectedRevisionRef]) {
    assert.ok(!page.body.includes(leaked), `${leaked} must not be disclosed`);
  }
  const byRecord = json(await call(running.base, "/api/audit/history?recordId=p-0002", { headers: machine(TOKENS.auditRead) })).items;
  assert.ok(byRecord.some((item) => item.eventId === linked.event.eventId));
  assert.ok(!byRecord.some((item) => item.eventId === foreign.eventId));
  const exported = await call(running.base, "/api/audit/export?format=json", { headers: machine(TOKENS.auditExport) });
  assert.equal(exported.status, 200);
  assert.ok(!exported.body.includes(foreign.eventId));
  assert.ok(!exported.body.includes("555-777-0000"));
});
