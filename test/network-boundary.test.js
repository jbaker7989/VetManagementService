import test from "node:test";
import assert from "node:assert/strict";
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
    dataStore: { listPatients: async () => { reads += 1; return []; } },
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

test("SEC-002 readiness reflects storage and drain state while liveness stays independent", async (t) => {
  let draining = false;
  let storageOk = true;
  const server = createApp({
    env: {},
    isDraining: () => draining,
    dataStore: {
      listPatients: async () => { if (!storageOk) throw new Error("internal storage details"); return []; },
      listVisits: async () => [],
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
