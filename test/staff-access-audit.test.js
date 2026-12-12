// #16 real-boundary tests: these use the REAL createStore datastore (and the real
// OIDC/HTTP boundary). They depend on #15's durable appendAuditEvent/listAuditEvents
// and are expected to fail until #15 is integrated (see specs/004-aud-staff/converge.md).
import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import path from "node:path";
import { chmod, open, readdir, stat } from "node:fs/promises";
import { createStore } from "../lib/store.js";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const ORIGIN = "https://clinic.test";
const READ_TOKEN = "readTokenSynthetic_0123456789abcdefghijkl";
const FULL_TOKEN = "fullTokenSynthetic_0123456789abcdefghijkl";
const BAD_TOKEN = "wrongTokenSynthetic_0123456789abcdefghijk";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const clinicEnv = (issuer = "https://issuer.test") => ({
  HOST: "127.0.0.1", PORT: "3000", ALLOWED_ORIGINS: ORIGIN, VET_CLINIC_ID: "north",
  VET_OIDC_ISSUER: issuer, VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: `${ORIGIN}/auth/callback`,
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff-1", id: "staff-1", role: "veterinarian" }]),
  VET_API_CLIENTS: JSON.stringify([
    { id: "reader", sha256: sha256(READ_TOKEN), permissions: ["read"] },
    { id: "frontdesk", sha256: sha256(FULL_TOKEN), permissions: ["read", "contact"] },
  ]),
});
const machine = (token) => ({ Authorization: `Bearer ${token}`, Origin: ORIGIN });

function call(base, route, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(route, base), { method, headers: { Host: "clinic.test", ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body)); else req.end();
  });
}

async function serve(app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}

const syntheticPatients = (count) => Array.from({ length: count }, (_, i) => ({
  id: `p-${String(i + 1).padStart(4, "0")}`, name: `Synthetic Pet ${i + 1}`, species: "cat",
  owner: { name: `Owner ${i + 1}`, phone: `555-010-${String(i).padStart(4, "0")}`, email: `owner${i + 1}@example.test`, address: `${i + 1} Synthetic Way` },
}));

async function reopenedEvents(temp) {
  const reopened = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  return reopened.listAuditEvents();
}

// Finds the SQLite authority #15 creates (contract-preferred) so the test can hold its write lock.
async function findSqliteFiles(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    const handle = await open(file, "r");
    try {
      const header = Buffer.alloc(16);
      await handle.read(header, 0, 16, 0);
      if (header.toString("latin1") === "SQLite format 3\0") found.push(file);
    } finally { await handle.close(); }
  }
  return found;
}

// Makes the real durable audit boundary unavailable for writes while reads still work:
// a competing connection holds the SQLite write lock (busy storage); without SQLite,
// the storage tree becomes read-only.
async function breakAuditWrites(temp) {
  const databases = await findSqliteFiles(temp.directory);
  if (databases.length) {
    const { DatabaseSync } = await import("node:sqlite");
    const holders = databases.map((file) => {
      const db = new DatabaseSync(file);
      db.exec("BEGIN EXCLUSIVE");
      return db;
    });
    return () => { for (const db of holders) { try { db.exec("ROLLBACK"); } catch {} db.close(); } };
  }
  const entries = await readdir(temp.directory, { withFileTypes: true, recursive: true });
  const modes = [];
  for (const entry of entries) {
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    modes.push([file, (await stat(file)).mode]);
  }
  modes.push([temp.directory, (await stat(temp.directory)).mode]);
  for (const [file, mode] of modes) await chmod(file, mode & 0o555);
  return async () => { for (const [file, mode] of modes.reverse()) await chmod(file, mode); };
}

test("AUD-016 integration: a real datastore audit outage blocks disclosure with a generic 503 and no protected bytes", async (t) => {
  const temp = await createTempStore({ patients: syntheticPatients(3) });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv() }));
  let restore = async () => {};
  t.after(async () => { await restore(); await running.close(); await temp.close(); });

  const before = await call(running.base, "/api/patients", { headers: machine(FULL_TOKEN) });
  assert.equal(before.status, 200, "baseline read succeeds and initializes the durable audit authority");
  assert.equal((await temp.store.listAuditEvents()).filter((event) => event.action === "patient_list_read").length, 1);

  restore = await breakAuditWrites(temp);
  assert.equal((await temp.store.listPatients()).length, 3, "clinical reads still work; only audit persistence is down");
  await assert.rejects(temp.store.appendAuditEvent({
    action: "patient_list_read", outcome: "success", actor: { type: "system", id: "probe", clinicId: "north", role: "service" },
  }), "precondition: the real append boundary is unavailable");

  for (const route of ["/api/patients", "/api/patients/p-0001/contact", "/api/visits"]) {
    const response = await call(running.base, route, { headers: machine(FULL_TOKEN) });
    assert.equal(response.status, 503, `${route} fails closed`);
    assert.deepEqual(JSON.parse(response.body), { error: "Service temporarily unavailable" });
    assert.doesNotMatch(response.body, /Synthetic|Owner|example\.test|555-010|p-0001|SQLITE|sqlite|EACCES|tmp/);
    assert.equal(response.headers["cache-control"], "no-store");
  }
  assert.equal((await call(running.base, "/readyz")).status, 503, "readiness fails closed while audit is unavailable");
  assert.equal((await call(running.base, "/livez")).status, 200, "liveness stays process-only");

  await restore();
  restore = async () => {};
  const recovered = await call(running.base, "/api/patients/p-0001/contact", { headers: machine(FULL_TOKEN) });
  assert.equal(recovered.status, 200, "disclosure resumes once audit persistence recovers");
  const events = await reopenedEvents(temp);
  assert.equal(events.filter((event) => event.action === "patient_contact_read" && event.outcome === "success").length, 1,
    "no success event was recorded for the reads refused during the outage");
});

test("AUD-016 integration: authentication and permission denials persist through the real datastore with trusted identity only", async (t) => {
  const temp = await createTempStore({ patients: syntheticPatients(1) });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv() }));
  t.after(async () => { await running.close(); await temp.close(); });

  const badToken = await call(running.base, "/api/patients", { headers: machine(BAD_TOKEN) });
  assert.equal(badToken.status, 401);
  const wrongScope = await call(running.base, "/api/patients/p-0001/contact", { headers: { ...machine(READ_TOKEN), "X-Vet-Actor": "admin", "X-Clinic-Id": "south" } });
  assert.equal(wrongScope.status, 403);
  assert.doesNotMatch(wrongScope.body, /Owner|example\.test/);
  const noLogin = await call(running.base, "/api/patients", { headers: { Origin: ORIGIN, "X-Requested-With": "vet-agent" } });
  assert.equal(noLogin.status, 401);
  const badHost = await call(running.base, "/api/patients", { headers: { Host: "evil.test", ...machine(FULL_TOKEN) } });
  assert.equal(badHost.status, 403);

  const events = await reopenedEvents(temp);
  const byAction = (action) => events.filter((event) => event.action === action);
  const [machineDenied] = byAction("machine_authentication");
  assert.equal(machineDenied.outcome, "denied");
  assert.deepEqual(machineDenied.actor, { type: "anonymous", id: null, clinicId: "north", role: null });
  const scopeDenied = byAction("request_guard").find((event) => event.actor.type === "integration");
  assert.deepEqual(scopeDenied.actor, { type: "integration", id: "reader", clinicId: "north", role: "integration" });
  assert.equal(scopeDenied.outcome, "denied");
  assert.equal(scopeDenied.clinicId, "north", "request headers cannot move the event to another clinic");
  assert.ok(byAction("api_access").some((event) => event.outcome === "denied" && event.actor.type === "anonymous"));
  assert.ok(byAction("request_guard").some((event) => event.actor.type === "anonymous"), "host denial is durable too");
  assert.equal(byAction("patient_contact_read").length, 0, "no disclosure event for a denied read");
  const serialized = JSON.stringify(events);
  for (const secret of [READ_TOKEN, FULL_TOKEN, BAD_TOKEN, "Bearer", "evil.test", "south", "example.test", "555-010"]) {
    assert.ok(!serialized.includes(secret), `${secret} must not be persisted`);
  }
  for (const event of events) {
    assert.match(event.eventId, /^[0-9a-f-]{36}$/);
    assert.ok(Number.isInteger(event.sequence));
    assert.match(event.requestId, /^[0-9a-f-]{36}$/);
  }
});

test("AUD-016 end-to-end: OIDC staff reads are durably attributed with actual scope and survive reopen", async (t) => {
  const provider = await startOidcProvider();
  const temp = await createTempStore({
    patients: syntheticPatients(3),
    visits: [{ id: "v-0001", patientId: "p-0001", reasonForVisit: "Synthetic limp", status: "checked-in" }, { id: "v-0002", patientId: "p-0002", reasonForVisit: "Synthetic cough", status: "checked-in" }],
  });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv(provider.issuer), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await running.close(); await temp.close(); await provider.close(); });

  const login = await call(running.base, "/auth/login");
  const state = /__Host-vet-oidc=([^;]+)/.exec(login.headers["set-cookie"].find((cookie) => cookie.startsWith("__Host-vet-oidc=")))[1];
  const authorize = new URL(login.headers.location);
  const authorized = await call(provider.issuer, `${authorize.pathname}${authorize.search}`);
  const callback = new URL(authorized.headers.location);
  const signedIn = await call(running.base, `${callback.pathname}${callback.search}`, { headers: { Cookie: `__Host-vet-oidc=${state}` } });
  assert.equal(signedIn.status, 302);
  const cookie = /__Host-vet-staff=([^;]+)/.exec(signedIn.headers["set-cookie"].find((value) => value.startsWith("__Host-vet-staff=")))[1];
  const headers = { Cookie: `__Host-vet-staff=${cookie}`, Origin: ORIGIN, "X-Requested-With": "vet-agent", "X-Vet-Actor": "spoofed-admin", "X-Clinic-Id": "south" };

  const list = await call(running.base, "/api/patients?actor=spoofed-admin", { headers });
  assert.equal(list.status, 200);
  assert.equal(JSON.parse(list.body).length, 3);
  const contact = await call(running.base, "/api/patients/p-0002/contact", { headers });
  assert.equal(contact.status, 200);
  assert.equal(JSON.parse(contact.body).owner.email, "owner2@example.test");
  const visits = await call(running.base, "/api/visits?patientId=p-0001", { headers });
  assert.deepEqual(JSON.parse(visits.body).map((visit) => visit.id), ["v-0001"]);
  const logout = await call(running.base, "/api/logout", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: {} });
  assert.equal(logout.status, 200);

  await running.close();
  const events = await reopenedEvents(temp);
  const staffActor = { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" };
  const find = (action) => events.find((event) => event.action === action && event.outcome === "success");
  for (const action of ["staff_login", "patient_list_read", "patient_contact_read", "visit_list_read", "staff_logout"]) {
    const event = find(action);
    assert.ok(event, `${action} persisted`);
    assert.deepEqual(event.actor, staffActor, `${action} actor comes from verified OIDC identity`);
    assert.equal(event.clinicId, "north");
    assert.equal(event.schemaVersion, 1);
  }
  assert.deepEqual(find("patient_list_read").scope, { recordIds: ["p-0001", "p-0002", "p-0003"], count: 3, truncated: false });
  assert.deepEqual(find("patient_contact_read").scope, { recordIds: ["p-0002"], count: 1, truncated: false });
  assert.deepEqual(find("patient_contact_read").target, { type: "patient", id: "p-0002" });
  assert.deepEqual(find("visit_list_read").scope, { recordIds: ["v-0001"], count: 1, truncated: false }, "scope is the filtered, actually returned rows");
  const order = ["staff_login", "patient_list_read", "patient_contact_read", "visit_list_read", "staff_logout"].map((action) => find(action).sequence);
  assert.deepEqual([...order].sort((a, b) => a - b), order, "durable sequence follows request order");
  assert.equal(new Set(events.map((event) => event.eventId)).size, events.length);
  const serialized = JSON.stringify(events);
  for (const value of ["owner2@example.test", "555-010", "Synthetic Way", "Synthetic limp", "spoofed-admin", "south", cookie]) {
    assert.ok(!serialized.includes(value), `${value} must not be persisted in audit events`);
  }
});

test("AUD-016 end-to-end: machine reads are bounded to 100 recorded rows per page and each page is durably scoped", async (t) => {
  const temp = await createTempStore({ patients: syntheticPatients(105) });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv() }));
  t.after(async () => { await running.close(); await temp.close(); });

  const first = await call(running.base, "/api/patients", { headers: machine(READ_TOKEN) });
  assert.equal(first.status, 200);
  assert.equal(JSON.parse(first.body).length, 100);
  assert.equal(first.headers["x-total-count"], "105");
  assert.equal(first.headers["x-next-offset"], "100");
  const second = await call(running.base, "/api/patients?offset=100", { headers: machine(READ_TOKEN) });
  assert.deepEqual(JSON.parse(second.body).map((patient) => patient.id), ["p-0101", "p-0102", "p-0103", "p-0104", "p-0105"]);
  assert.equal(second.headers["x-next-offset"], undefined);
  assert.equal((await call(running.base, "/api/patients?offset=-5", { headers: machine(READ_TOKEN) })).status, 400);

  const reads = (await reopenedEvents(temp)).filter((event) => event.action === "patient_list_read");
  assert.equal(reads.length, 2, "the invalid page request disclosed nothing and recorded no success");
  assert.equal(reads[0].scope.recordIds.length, 100);
  assert.deepEqual(reads[0].scope, { recordIds: syntheticPatients(100).map((p) => p.id), count: 100, truncated: false });
  assert.deepEqual(reads[1].scope.recordIds, ["p-0101", "p-0102", "p-0103", "p-0104", "p-0105"]);
  assert.equal(reads[0].metadata.totalCount, 105);
  assert.deepEqual(reads[0].actor, { type: "integration", id: "reader", clinicId: "north", role: "integration" });
});

test("AUD-016 integration: rejected requests and contact misses persist through the real datastore", async (t) => {
  const temp = await createTempStore({ patients: syntheticPatients(1) });
  const running = await serve(createApp({ dataStore: temp.store, env: clinicEnv() }));
  t.after(async () => { await running.close(); await temp.close(); });
  const unsupported = await call(running.base, "/api/session", { method: "POST", headers: { ...machine(FULL_TOKEN), "Content-Type": "text/plain" }, body: {} });
  assert.equal(unsupported.status, 415);
  const miss = await call(running.base, "/api/patients/p-4040/contact", { headers: machine(FULL_TOKEN) });
  assert.equal(miss.status, 404);
  const badPage = await call(running.base, "/api/patients?offset=abc", { headers: machine(READ_TOKEN) });
  assert.equal(badPage.status, 400);

  const events = await reopenedEvents(temp);
  const rejected = events.filter((event) => event.action === "request_rejected");
  assert.deepEqual(rejected.map((event) => [event.metadata.reason, event.metadata.status]), [["invalid_request", 415], ["invalid", 400]]);
  assert.deepEqual(rejected[0].actor, { type: "integration", id: "frontdesk", clinicId: "north", role: "integration" });
  const contactMiss = events.find((event) => event.action === "patient_contact_read");
  assert.equal(contactMiss.outcome, "failure");
  assert.deepEqual(contactMiss.target, { type: "patient", id: "p-4040" });
  assert.ok(!JSON.stringify(events).includes(FULL_TOKEN));
});
