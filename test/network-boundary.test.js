import { createSessionRegistry } from "../lib/sessionRegistry.js";
import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { once } from "node:events";
import { createApp } from "../server.js";
import { createRequestGuard } from "../lib/requestGuard.js";
import { resolveListenHost, resolveListenPort } from "../lib/startupChecks.js";
import { startTestApp } from "./helpers/app.js";

const ui = { "X-Requested-With": "vet-agent" };

function status(url, path, options = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(path, url), options, (res) => {
      res.resume();
      res.once("end", () => resolve(res.statusCode));
    });
    req.once("error", reject);
    req.end(options.body);
  });
}

test("SEC-002 Story 1 validates listener settings and origin configuration before startup", () => {
  assert.equal(resolveListenPort({}), 3000);
  for (const PORT of ["", " 3000", "0", "65536", "3000.0", "80abc"]) {
    assert.throws(() => resolveListenPort({ PORT }), /PORT/);
  }
  assert.equal(resolveListenPort({ PORT: "65535" }), 65535);
  assert.equal(resolveListenHost({ HOST: "0:0:0:0:0:0:0:1" }), "::1");
  for (const HOST of ["", "localhost", "::ffff:127.0.0.1", "fe80::1%en0"]) {
    assert.throws(() => resolveListenHost({ HOST }), /HOST/);
  }
  assert.throws(() => createRequestGuard({ env: { HOST: "0.0.0.0" } }), /ALLOWED_ORIGINS/);
  for (const ALLOWED_ORIGINS of [
    "http://127.1:3000",
    "http://app.example./",
    "https://*.example",
    "http://user@localhost",
    "http://localhost/path",
    "http://localhost:3000,https://localhost:3000",
  ]) {
    assert.throws(() => createRequestGuard({ env: { ALLOWED_ORIGINS } }), /ALLOWED_ORIGINS/);
  }
});

test("SEC-002 Story 2 checks exact authorities, provenance, methods, and headers before accessing data", async (t) => {
  let reads = 0;
  let sessions = 0;
  const server = createApp({
    env: { ALLOWED_ORIGINS: "https://clinic.test,https://other.test", HEALTH_HOSTS: "probe.test:3000" },
    // #16: protected reads require the durable audit interface; denials are recorded through it too.
    dataStore: { listPatients: async () => { reads += 1; return []; }, appendAuditEvent: async (input) => ({ ...input, eventId: "synthetic" }) },
    getSession: async () => { sessions += 1; },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const Host = "CLINIC.test:443";
  const valid = { Host, ...ui, Origin: "https://clinic.test" };
  for (const headers of [
    { ...valid, Host: "clinic.test:444" },
    { ...valid, Host: "clinic.test." },
    { ...valid, Host: "not-configured.test", "X-Forwarded-Host": Host },
    { ...valid, Origin: "http://clinic.test" },
    { ...valid, Origin: "https://other.test" },
    { ...valid, Origin: "null" },
    { ...valid, Origin: ["https://clinic.test", "https://clinic.test"] },
    { ...valid, Referer: "https://other.test/" },
    { ...valid, "Sec-Fetch-Site": "same-site" },
    { Host, ...ui },
    { Host, Origin: valid.Origin },
  ]) {
    assert.equal(await status(url, "/API/patients", { headers }), 403);
  }
  assert.equal(await status(url, "/api/chat", { method: "OPTIONS", headers: valid }), 403);
  assert.equal(await status(url, "/api/upload", {
    method: "POST", headers: { ...valid, Origin: "https://other.test", "Content-Type": "application/json" }, body: "{",
  }), 403);
  assert.equal(await status(url, "/api/chat", {
    method: "POST", headers: { ...valid, "Content-Type": "text/plain" }, body: "{}",
  }), 415);
  assert.equal(await status(url, "/api/patients", { headers: { Host: "probe.test:3000", ...ui } }), 403);
  assert.equal(await status(url, "/livez", { headers: { Host: "probe.test:3000" }, method: "HEAD" }), 200);
  assert.equal(await status(url, "/livez?extra", { headers: { Host: "probe.test:3000" } }), 403);
  assert.equal(reads, 0);
  assert.equal(sessions, 0);

  assert.equal(await status(url, "/api/patients", { method: "HEAD", headers: valid }), 200);
  assert.equal(await status(url, "/api/patients", { headers: { Host, ...ui, Referer: "https://clinic.test/somewhere?tab=1" } }), 200);
  assert.equal(await status(url, "/api/patients", { headers: { Host, ...ui, "Sec-Fetch-Site": "same-origin" } }), 200);
  assert.equal(reads, 3);
});

test("SEC-002 machine HTTP clients retain scoped, isolated sessions and support digest rotation", async (t) => {
  const credentials = [
    ["export", "a".repeat(43), ["read"]],
    ["worker", "b".repeat(43), ["chat"]],
    ["worker", "c".repeat(43), ["chat"]],
    ["other", "d".repeat(43), ["chat"]],
  ];
  const VET_API_CLIENTS = JSON.stringify(credentials.map(([id, token, permissions]) => ({
    id, sha256: createHash("sha256").update(token).digest("hex"), permissions,
  })));
  const app = await startTestApp({ env: { VET_API_CLIENTS }, response: "QA response" });
  t.after(() => app.close());
  const call = (token, route, body, extra = {}) => fetch(app.url + route, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...extra },
    body: body && JSON.stringify(body),
  });
  const [reader, worker, replacement, other] = credentials.map((entry) => entry[1]);
  const response = await call(reader, "/api/patients");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await call(reader, "/api/patients/p1/contact")).status, 403);
  assert.equal((await call(reader, "/api/upload", {})).status, 403);
  assert.equal((await call("z".repeat(43), "/api/patients", undefined, { ...ui, Origin: app.url })).status, 401);
  assert.equal((await call(reader, "/api/patients", undefined, { Origin: "https://untrusted.test" })).status, 403);
  assert.equal((await call(worker, "/api/chat", { message: "QA", sessionId: app.sessionId })).status, 403);
  const { sessionId } = await (await call(worker, "/api/session", {})).json();
  assert.equal((await call(other, "/api/chat", { message: "QA", sessionId })).status, 403);
  const stream = await call(replacement, "/api/chat", { message: "QA", sessionId });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("content-type"), /ndjson/);
  const events = (await stream.text()).trim().split("\n").map(JSON.parse);
  assert.equal(events.filter(({ type }) => type === "text").map(({ delta }) => delta).join(""), "QA response");
  assert.equal(events.at(-1).type, "done");
});

test("forwarded Basic auth uses the browser boundary and invalid bearer never falls back", async (t) => {
  const app = await startTestApp();
  t.after(() => app.close());
  const Authorization = "Basic Zml4dHVyZTpmaXh0dXJl";
  const headers = { ...ui, Authorization };
  assert.equal((await app.fetch("/api/patients", { headers })).status, 200);
  assert.equal((await app.fetch("/api/patients", { headers: { Authorization } })).status, 403);
  assert.equal((await app.fetch("/api/patients", { headers: { ...headers, Origin: "https://other.test" } })).status, 403);
  for (const Authorization of ["Basic x", "Basic Zml4dHVyZQ==", "Bearer invalid"]) {
    const rejected = await app.fetch("/api/patients", { headers: { ...ui, Authorization } });
    assert.equal(rejected.status, 401);
    assert.equal(rejected.headers.get("www-authenticate"), "Bearer");
  }
  assert.equal((await app.fetch("/api/session", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}",
  })).status, 200);
  assert.equal(await status(app.url, "/api/patients", {
    headers: { ...ui, Origin: app.url, Authorization: [Authorization, "Bearer invalid"] },
  }), 403);
});

test("staff can decide integration proposals while machine credentials cannot", async (t) => {
  const token = "test-token-".repeat(4);
  const VET_API_CLIENTS = JSON.stringify([{
    id: "integration", sha256: createHash("sha256").update(token).digest("hex"), permissions: ["chat", "approval"],
  }]);
  const app = await startTestApp({
    env: { VET_API_CLIENTS },
    async onPrompt({ approvals, sessionId }) {
      await approvals.propose(sessionId, "upsert_patient", { name: "Integration QA Cat", species: "cat" }, "chat");
    },
  });
  t.after(() => app.close());
  const bearer = { Authorization: `Bearer ${token}` };
  const send = (route, body, browser = false) => {
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(browser ? ui : bearer) },
      body: JSON.stringify(body),
    };
    return browser ? app.fetch(route, options) : fetch(app.url + route, options);
  };
  const { sessionId } = await (await send("/api/session", {})).json();
  const browserActions = () => app.fetch(`/api/actions?sessionId=${app.sessionId}`);
  const chat = send("/api/chat", { sessionId, message: "QA proposal" });
  async function pendingProposal() {
    for (let attempts = 0; attempts < 40; attempts++) {
      const [proposal] = await (await browserActions()).json();
      if (proposal) return proposal;
      await delay(10);
    }
    assert.fail("Staff queue did not receive the integration proposal");
  }
  const proposal = await pendingProposal();
  assert.equal(proposal?.source, "integration");
  assert.equal((await fetch(app.url + `/api/actions?sessionId=${sessionId}`, { headers: bearer })).status, 403);
  const approve = `/api/actions/${proposal.id}/approve`;
  const reject = `/api/actions/${proposal.id}/reject`;
  assert.equal((await send(approve, { sessionId })).status, 403);
  assert.equal((await send(reject, { sessionId })).status, 403);
  assert.deepEqual(await app.store.listPatients(), []);
  const attempts = await Promise.all([
    send(approve, { sessionId: app.sessionId }, true),
    send(approve, { sessionId: app.sessionId }, true),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 404]);
  await (await chat).text();
  assert.deepEqual((await app.store.listPatients()).map(({ name }) => name), ["Integration QA Cat"]);
  assert.deepEqual(await (await browserActions()).json(), []);
  assert.equal((await send(approve, { sessionId: app.sessionId }, true)).status, 404);

  const rejectedChat = send("/api/chat", { sessionId, message: "Another QA proposal" });
  const second = await pendingProposal();
  assert.equal((await send(`/api/actions/${second.id}/reject`, { sessionId: app.sessionId }, true)).status, 200);
  await (await rejectedChat).text();
  assert.deepEqual((await app.store.listPatients()).map(({ name }) => name), ["Integration QA Cat"]);
  assert.deepEqual(await (await browserActions()).json(), []);
});

test("SEC-002 readiness reflects storage and drain state while liveness stays independent", async (t) => {
  let draining = false;
  let storageOk = true;
  const server = createApp({
    env: {},
    isDraining: () => draining,
    dataStore: {
      listPatients: async () => { if (!storageOk) throw new Error("internal storage details"); return []; },
      listVisits: async () => [],
      // #16: readiness also requires the durable audit authority (fails closed when absent).
      appendAuditEvent: async (input) => input,
      getAuditHealth: async () => { if (!storageOk) throw new Error("internal audit details"); return { status: "ok" }; },
    },
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await status(url, "/readyz"), 200);
  storageOk = false;
  assert.equal(await status(url, "/health"), 503);
  assert.equal(await status(url, "/livez"), 200);
  storageOk = true;
  draining = true;
  assert.equal(await status(url, "/readyz", { method: "HEAD" }), 503);
});

test("staff review expiry returns a coded denial, preserves the mutation boundary, and allows safe renewal", async (t) => {
  let time = 0;
  const sessionRegistry = createSessionRegistry({ idleMs: 100, now: () => time });
  const app = await startTestApp({ sessionRegistry });
  t.after(() => app.close());
  const firstStaff = app.sessionId;
  const ownDecision = app.approvals.propose(firstStaff, "upsert_patient", { name: "Old session", species: "cat" }, "chat");
  const [own] = await app.approvals.list(firstStaff);
  time = 75;
  const integration = await sessionRegistry.issue("machine:qa");
  const integrationDecision = app.approvals.propose(integration, "upsert_patient", { name: "QA integration", species: "cat" }, "chat");
  const [shared] = await app.approvals.list(integration);
  t.after(() => app.approvals.reject(firstStaff, own.id));
  t.after(() => app.approvals.reject(integration, shared.id));
  const get = (id) => app.fetch(`/api/actions?sessionId=${id}`);
  const post = (route, sessionId) => app.fetch(route, {
    method: "POST",
    headers: { ...ui, "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId }),
  });
  assert.equal((await get(firstStaff)).status, 200);
  time = 101;
  const expired = await get(firstStaff);
  assert.equal(expired.status, 403);
  assert.equal((await expired.json()).code, "SESSION_UNAVAILABLE");
  assert.equal((await (await get(integration)).json()).code, "SESSION_UNAVAILABLE");
  const denied = await app.fetch(`/api/actions?sessionId=${firstStaff}`, { headers: { Origin: app.url } });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, undefined);

  const action = `/api/actions/${shared.id}/approve`;
  const refused = await post(action, firstStaff);
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "SESSION_UNAVAILABLE");
  assert.deepEqual(await app.store.listPatients(), []);
  const { sessionId: renewed } = await (await post("/api/session", firstStaff)).json();
  assert.notEqual(renewed, firstStaff);
  const current = await (await get(renewed)).json();
  assert.deepEqual(current.map(({ id, source }) => ({ id, source })), [{ id: shared.id, source: "integration" }]);
  assert.equal("sessionId" in current[0], false);
  assert.equal((await post(action, renewed)).status, 200);
  assert.equal((await integrationDecision).approved, true);
  assert.equal((await post(action, renewed)).status, 404);
  assert.deepEqual((await app.store.listPatients()).map(({ name }) => name), ["QA integration"]);
  app.approvals.reject(firstStaff, own.id);
  assert.equal((await ownDecision).approved, false);
});
