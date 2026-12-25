// #16 HTTP behavior tests with a CONTROLLED injected audit store. The clinical
// data is the real file-backed createStore; only appendAuditEvent is replaced so the
// tests can hold, fail and inspect the audit call. These isolate HTTP ordering and
// fail-closed behavior. They are NOT durable persistence evidence; that is
// test/staff-access-audit.test.js against the real datastore.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { randomUUID } from "node:crypto";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";

const GENERIC = { error: "Service temporarily unavailable" };

function controlledAudit(store, { fail = () => false } = {}) {
  const events = [];
  const contexts = [];
  const holds = [];
  const audited = {
    ...store,
    events,
    contexts,
    hold() { let release; const ready = new Promise((resolve) => { release = resolve; }); holds.push(ready); return release; },
    async upsertVisit(input, context) { contexts.push(context); return store.upsertVisit(input, context); },
    async assignOpenVisit(input, context) { contexts.push(context); return store.assignOpenVisit(input, context); }, // #24 assignment transaction
    async upsertPatient(input, context) { contexts.push(context); return store.upsertPatient(input, context); },
    async appendAuditEvent(input) {
      const held = holds.shift();
      if (held) await held;
      if (fail(input)) throw new Error("SQLITE_FULL: /private/clinic/audit.db is full");
      const event = { schemaVersion: 1, eventId: randomUUID(), sequence: events.length + 1, timestamp: new Date().toISOString(), ...input };
      events.push(event);
      return event;
    },
    async listAuditEvents() { return [...events]; },
    async getAuditHealth() { if (fail({})) throw new Error("unavailable"); return { status: "ok" }; },
  };
  return audited;
}

async function serveLocal({ patients = [], visits = [], fail, onPrompt, limits } = {}) {
  const temp = await createTempStore({ patients, visits });
  const dataStore = controlledAudit(temp.store, { fail });
  const approvals = createApprovalGate({ store: dataStore, timeoutMs: 5000 });
  const prompts = [];
  const app = createApp({
    dataStore, env: {}, approvals, sessions: createSessionRegistry({ idleMs: 60_000 }), ...(limits ? { limits } : {}),
    getSession: async () => ({
      subscribe: () => () => {},
      async prompt(message) { prompts.push(message); await onPrompt?.(message); },
    }),
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const fetchApi = (route, { method = "GET", body, headers = {} } = {}) => fetch(`${url}${route}`, {
    method, headers: { Origin: url, "X-Requested-With": "vet-agent", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sessionId = (await (await fetchApi("/api/session", { method: "POST", body: {} })).json()).sessionId;
  return {
    url, dataStore, approvals, prompts, fetchApi, sessionId,
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await temp.close(); },
  };
}

const patients = [
  { id: "p-0001", name: "Hidden Cat", species: "cat", owner: { name: "Ada Owner", phone: "555-010-0001", email: "ada@example.test", address: "1 Synthetic Way" } },
];
const visits = [{ id: "v-0001", patientId: "p-0001", reasonForVisit: "Synthetic limp", status: "checked-in", assignedVeterinarian: null }];

test("AUD-016 http: protected bytes wait for the durable disclosure event to commit", async (t) => {
  const app = await serveLocal({ patients });
  t.after(() => app.close());
  const release = app.dataStore.hold();
  let settled = false;
  const pending = app.fetchApi("/api/patients/p-0001/contact").then((response) => { settled = true; return response; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(settled, false, "no response bytes before the audit append commits");
  assert.equal(app.dataStore.events.length, 0);
  release();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal((await response.json()).owner.email, "ada@example.test");
  const [event] = app.dataStore.events;
  assert.equal(event.action, "patient_contact_read");
  assert.deepEqual(event.actor, { type: "anonymous", id: null, clinicId: null, role: null }, "local mode stays explicitly anonymous");
  assert.match(event.requestId, /^[0-9a-f-]{36}$/);
});

test("AUD-016 http: every disclosure route fails closed with a generic 503 when the audit append fails", async (t) => {
  let outage = false;
  const app = await serveLocal({ patients, visits, fail: () => outage });
  t.after(() => app.close());
  const pendingAction = app.approvals.propose(app.sessionId, "upsert_patient", { id: "p-0001", name: "Renamed Hidden Cat" }, "chat");
  while (!(await app.approvals.listForStaff(app.sessionId, () => false)).length) await new Promise((resolve) => setImmediate(resolve));
  outage = true;
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));
  const requests = [
    ["/api/patients"], ["/api/patients/p-0001/contact"], ["/api/visits"], ["/api/veterinarians"],
    [`/api/actions?sessionId=${app.sessionId}`],
    ["/api/chat", { method: "POST", body: { sessionId: app.sessionId, message: "Show Hidden Cat owner phone" } }],
    ["/api/upload", { method: "POST", body: { sessionId: app.sessionId, filename: "p.json", content: JSON.stringify([{ name: "Hidden Cat", species: "cat", owner: { name: "Ada Owner" } }]) } }],
    ["/api/upload", { method: "POST", body: { sessionId: app.sessionId, filename: "notes.txt", content: "Hidden Cat came in limping; owner Ada" } }],
  ];
  for (const [route, options] of requests) {
    const response = await app.fetchApi(route, options);
    const body = await response.text();
    assert.equal(response.status, 503, `${route} fails closed`);
    assert.deepEqual(JSON.parse(body), GENERIC, `${route} is generic`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(body, /Hidden|Ada|555-010|example\.test|Synthetic|SQLITE|private|Renamed/);
  }
  assert.deepEqual(app.prompts, [], "no agent turn starts without its durable intent event");
  assert.equal((await app.approvals.listForStaff(app.sessionId, () => false)).length, 1, "the pending action is untouched");
  // #17: the proposal itself is durable before the outage; nothing at all is recorded during it.
  assert.deepEqual(app.dataStore.events.map(({ action }) => action), ["workflow.proposal"]);
  assert.equal((await app.fetchApi("/readyz")).status, 503);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
  outage = false;
  assert.equal((await app.fetchApi(`/api/actions/${(await app.approvals.listForStaff(app.sessionId, () => false))[0].id}/reject`, { method: "POST", body: { sessionId: app.sessionId } })).status, 200);
  assert.equal((await pendingAction).approved, false);
});

test("AUD-016 http: staff review and mutations link to the request without duplicate success events", async (t) => {
  let failReject = false;
  const app = await serveLocal({ patients, visits, fail: (input) => failReject && input.action === "approval_reject" });
  t.after(() => app.close());

  const assigned = await app.fetchApi("/api/patients/p-0001/assign-veterinarian", { method: "POST", body: { veterinarianId: null } });
  assert.equal(assigned.status, 200);
  assert.match(app.dataStore.contexts.at(-1).requestId, /^[0-9a-f-]{36}$/, "the mutation transaction receives the HTTP request ID");
  assert.deepEqual(app.dataStore.contexts.at(-1).actor, { type: "anonymous", id: null, clinicId: null, role: null });
  assert.equal(app.dataStore.events.filter((event) => event.outcome === "success").length, 0,
    "the store transaction is the only mutation success event; HTTP adds none");

  const missing = await app.fetchApi("/api/patients/p-9999/assign-veterinarian", { method: "POST", body: { veterinarianId: null } });
  assert.equal(missing.status, 404);
  const failure = app.dataStore.events.find((event) => event.action === "visit_assignment");
  assert.equal(failure.outcome, "failure");
  assert.deepEqual(failure.target, { type: "patient", id: "p-9999" });

  const proposal = app.approvals.propose(app.sessionId, "upsert_patient", { id: "p-0001", name: "Should Not Apply" }, "chat");
  while (!(await app.approvals.listForStaff(app.sessionId, () => false)).length) await new Promise((resolve) => setImmediate(resolve));
  const [action] = await app.approvals.listForStaff(app.sessionId, () => false);
  failReject = true;
  const refused = await app.fetchApi(`/api/actions/${action.id}/reject`, { method: "POST", body: { sessionId: app.sessionId } });
  assert.equal(refused.status, 503);
  assert.equal((await app.approvals.listForStaff(app.sessionId, () => false)).length, 1, "rejection waits for its durable review event");
  failReject = false;
  assert.equal((await app.fetchApi(`/api/actions/${action.id}/reject`, { method: "POST", body: { sessionId: app.sessionId } })).status, 200);
  assert.equal((await proposal).approved, false);
  const review = app.dataStore.events.find((event) => event.action === "approval_reject");
  assert.deepEqual(review.target, { type: "approval_action", id: action.id });
  assert.equal(review.outcome, "success");
  assert.doesNotMatch(JSON.stringify(app.dataStore.events), /Should Not Apply|Hidden Cat|Synthetic limp/);
});

test("AUD-016 http: authentication denials stay denied and staff login fails closed when audit is unavailable", async (t) => {
  const provider = await startOidcProvider();
  const temp = await createTempStore({ patients });
  let outage = false;
  const dataStore = controlledAudit(temp.store, { fail: () => outage });
  const env = {
    HOST: "127.0.0.1", PORT: "3000", ALLOWED_ORIGINS: "https://clinic.test", VET_CLINIC_ID: "north",
    VET_OIDC_ISSUER: provider.issuer, VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: "https://clinic.test/auth/callback",
    VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff-1", id: "staff-1", role: "veterinarian" }]),
  };
  const server = createApp({ dataStore, env, allowLoopbackOIDCForTests: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await temp.close(); await provider.close(); });
  const get = (route, headers = {}, origin = base) => new Promise((resolve, reject) => {
    const req = request(new URL(route, origin), { headers: { Host: "clinic.test", ...headers } }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
  const cookies = (response) => [response.headers["set-cookie"] ?? []].flat();

  outage = true;
  const unauthenticated = await get("/api/patients", { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" });
  assert.equal(unauthenticated.status, 401, "denial is still a denial when its audit cannot be written");
  const badToken = await get("/api/patients", { Origin: "https://clinic.test", Authorization: `Bearer ${"x".repeat(40)}` });
  assert.equal(badToken.status, 401);

  const login = await get("/auth/login");
  const state = /__Host-vet-oidc=([^;]+)/.exec(cookies(login).find((cookie) => cookie.startsWith("__Host-vet-oidc=")))[1];
  const authorize = new URL(login.headers.location);
  const authorized = await new Promise((resolve, reject) => {
    request(new URL(`${authorize.pathname}${authorize.search}`, provider.issuer), (res) => { res.resume(); resolve(res); }).on("error", reject).end();
  });
  const callback = new URL(authorized.headers.location);
  const refused = await get(`${callback.pathname}${callback.search}`, { Cookie: `__Host-vet-oidc=${state}` });
  assert.equal(refused.status, 503, "no staff session is issued without a durable login event");
  assert.ok(!cookies(refused).some((cookie) => /^__Host-vet-staff=[^;]/.test(cookie)));
  assert.equal(dataStore.events.length, 0);
  outage = false;
  const denied = await get("/api/patients", { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" });
  assert.equal(denied.status, 401);
  assert.equal(dataStore.events.at(-1).action, "api_access");
  assert.equal(dataStore.events.at(-1).outcome, "denied");
});

test("AUD-016 http: every rejected API request and contact miss is durably recorded before its response", async (t) => {
  const limits = { maxMessageChars: 50, maxToolCallsPerTurn: 25, chatPerWindow: 1000, uploadPerWindow: 2, rateWindowMs: 60_000 };
  const app = await serveLocal({ patients, limits });
  t.after(() => app.close());
  const raw = (route, init) => fetch(`${app.url}${route}`, { ...init, headers: { Origin: app.url, "X-Requested-With": "vet-agent", ...init?.headers } });
  const cases = [
    ["invalid_request", 415, () => raw("/api/chat", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" })],
    ["invalid", 400, () => raw("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" })],
    ["invalid_request", 413, () => raw("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pad: "x".repeat(2 * 1024 * 1024) }) })],
    ["session", 403, () => app.fetchApi("/api/chat", { method: "POST", body: { sessionId: "not-issued", message: "hi" } })],
    ["invalid", 400, () => app.fetchApi("/api/chat", { method: "POST", body: { sessionId: app.sessionId, message: "" } })],
    ["invalid_request", 413, () => app.fetchApi("/api/chat", { method: "POST", body: { sessionId: app.sessionId, message: "Hidden Cat ".repeat(20) } })],
    ["invalid", 400, () => app.fetchApi("/api/patients?offset=-1")],
    ["invalid", 400, () => app.fetchApi("/api/visits?patientId=a&patientId=b")],
    ["invalid", 400, () => app.fetchApi("/api/upload", { method: "POST", body: { sessionId: app.sessionId, filename: "p.json", content: "[{" } })],
    ["not_found", 404, () => app.fetchApi("/api/upload/confirm", { method: "POST", body: { sessionId: app.sessionId, pendingId: "missing" } })],
    ["not_found", 404, () => app.fetchApi("/api/no-such-route")],
  ];
  for (const [reason, status, send] of cases) {
    const before = app.dataStore.events.length;
    const response = await send();
    const body = await response.text();
    assert.equal(response.status, status, `${reason} keeps its ${status} response`);
    assert.doesNotMatch(body, /Hidden Cat|Ada|SQLITE/);
    const event = app.dataStore.events[before];
    assert.ok(event, `${reason} (${status}) produced a durable event before the response`);
    assert.equal(event.action, "request_rejected");
    assert.equal(event.outcome, "denied");
    assert.deepEqual({ reason: event.metadata.reason, status: event.metadata.status }, { reason, status });
    assert.deepEqual(event.actor, { type: "anonymous", id: null, clinicId: null, role: null });
  }
  // Rate limit: after the invalid upload above and one valid upload, the next in the window is rejected and recorded.
  const upload = { sessionId: app.sessionId, filename: "p.json", content: JSON.stringify([{ name: "New Cat", species: "cat" }]) };
  assert.equal((await app.fetchApi("/api/upload", { method: "POST", body: upload })).status, 200);
  const limited = await app.fetchApi("/api/upload", { method: "POST", body: upload });
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get("retry-after"));
  assert.deepEqual(app.dataStore.events.at(-1).metadata, { source: "http", reason: "rate_limited", status: 429 });

  const missing = await app.fetchApi("/api/patients/p-4040/contact");
  assert.equal(missing.status, 404);
  const miss = app.dataStore.events.at(-1);
  assert.deepEqual({ action: miss.action, outcome: miss.outcome, target: miss.target, reason: miss.metadata.reason },
    { action: "patient_contact_read", outcome: "failure", target: { type: "patient", id: "p-4040" }, reason: "not_found" });
  assert.equal(miss.scope, undefined, "a miss discloses and records no record scope");

  const flood = 130;
  const before = app.dataStore.events.length;
  for (let i = 0; i < flood; i++) assert.equal((await raw("/api/patients", { headers: { Origin: "https://evil.test" } })).status, 403);
  assert.equal(app.dataStore.events.length - before, flood, "denials past any per-minute count are all preserved");
});

test("AUD-016 http: a rejection whose evidence cannot be written is still refused, never accepted", async (t) => {
  const app = await serveLocal({ patients, fail: (input) => input.action === "request_rejected" });
  t.after(() => app.close());
  const response = await fetch(`${app.url}/api/chat`, { method: "POST", headers: { Origin: app.url, "X-Requested-With": "vet-agent", "Content-Type": "text/plain" }, body: "{}" });
  assert.equal(response.status, 415);
  assert.deepEqual(app.prompts, []);
});

test("AUD-016 http: a multi-row upload confirm gives each row its own operation ID under the request", async (t) => {
  const app = await serveLocal({ patients });
  t.after(() => app.close());
  // Mirror #15's idempotency rule: a reused requestId with a different operation conflicts.
  const byRequest = new Map();
  const upsertPatient = app.dataStore.upsertPatient;
  app.dataStore.upsertPatient = async (input, context) => {
    const key = JSON.stringify(input);
    if (byRequest.has(context.requestId) && byRequest.get(context.requestId) !== key) {
      throw Object.assign(new Error("REQUEST_CONFLICT"), { code: "REQUEST_CONFLICT" });
    }
    byRequest.set(context.requestId, key);
    return upsertPatient(input, context);
  };
  const content = "name,species,owner.name\nPip,dog,Synthetic One\nMoss,cat,Synthetic Two\n";
  const upload = await app.fetchApi("/api/upload", { method: "POST", body: { sessionId: app.sessionId, filename: "patients.csv", content } });
  const preview = (await upload.text()).trim().split("\n").map(JSON.parse).find(({ type }) => type === "preview");
  assert.equal(preview.created, 2);
  const confirm = await app.fetchApi("/api/upload/confirm", { method: "POST", body: { sessionId: app.sessionId, pendingId: preview.pendingId } });
  const summary = (await confirm.text()).trim().split("\n").map(JSON.parse).find(({ type }) => type === "summary");
  assert.equal(summary.created, 2, "both rows commit; the second is not a request conflict");
  assert.deepEqual(summary.rejected, []);
  const contexts = app.dataStore.contexts.filter((context) => context.source === "upload-confirm");
  assert.equal(contexts.length, 2);
  const parent = contexts[0].causationId;
  assert.match(parent, /^[0-9a-f-]{36}$/);
  assert.deepEqual(contexts.map((context) => context.requestId), [`${parent}:row-1`, `${parent}:row-2`]);
  assert.ok(contexts.every((context) => context.causationId === parent));
});
