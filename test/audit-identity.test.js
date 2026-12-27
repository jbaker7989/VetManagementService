import test from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createBackups } from "../lib/backups.js";
import { createAudit } from "../lib/audit.js";
import { createStore } from "../lib/store.js";
import { createApp } from "../server.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { importLegacyFixture } from "./helpers/legacyJson.js";

const OIDC_CLIENT = "vet-test-client";
const CALLBACK = "https://clinic.test/auth/callback";
const staffEnv = (issuer) => ({
  HOST: "127.0.0.1", PORT: "3000", ALLOWED_ORIGINS: "https://clinic.test", VET_CLINIC_ID: "north",
  VET_OIDC_ISSUER: issuer, VET_OIDC_CLIENT_ID: OIDC_CLIENT, VET_OIDC_REDIRECT_URI: CALLBACK,
  VET_STAFF_MEMBERS: JSON.stringify([{ sub: "oidc|staff-1", id: "staff-1", role: "veterinarian" }]),
});

function call(base, route, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    const req = request(url, { method, headers: { Host: "clinic.test", ...headers } }, (res) => {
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
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("AUD-001 integration binds clinic storage durably and rejects a different clinic", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  await temp.store.bindClinic("north");
  const other = createStore({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath });
  await assert.rejects(other.bindClinic("south"), /clinic storage binding/i);
  await assert.rejects(temp.store.bindClinic("south"), /clinic storage binding/i);
  await temp.store.checkReady();
});

test("AUD-001 mismatched clinic volume is unready and refuses API work", async (t) => {
  const provider = await startOidcProvider();
  const temp = await createTempStore();
  await temp.store.bindClinic("south");
  const running = await serve(createApp({ dataStore: temp.store, env: staffEnv(provider.issuer), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await running.close(); await temp.close(); await provider.close(); });
  assert.equal((await call(running.base, "/readyz")).status, 503);
  const response = await call(running.base, "/api/patients", { headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent" } });
  assert.equal(response.status, 503);
  assert.doesNotMatch(response.body, /south|north/);
});

test("AUD-001 integration carries the initiator and approving staff into the persisted change record", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 1000 });
  const initiator = { type: "staff", id: "assistant-user", clinicId: "north", role: "veterinarian" };
  const reviewer = { type: "staff", id: "reviewer-user", clinicId: "north", role: "admin" };
  const pending = gate.propose("session", "upsert_patient", { name: "Approved Cat", species: "cat" }, "chat", initiator);
  const [action] = await gate.list("session");
  assert.equal(await gate.approve("session", action.id, reviewer), true);
  await pending;
  const changes = (await readFile(path.join(path.dirname(temp.patientsPath), "backups/changes.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  // #17 (cycle-2 contract): the stable agent principal executes approved changes; initiator and reviewer stay separate.
  assert.deepEqual(changes[0].actor, { type: "system", id: "agent", clinicId: null, role: "service" });
  assert.deepEqual(changes[0].initiator, initiator);
  assert.deepEqual(changes[0].reviewer, reviewer);
});

test("AUD-001 legacy change records are labeled unknown without fabricating staff attribution", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const backupDir = path.join(path.dirname(temp.patientsPath), "backups");
  await mkdir(backupDir, { recursive: true });
  await writeFile(path.join(backupDir, "changes.jsonl"), JSON.stringify({ id: "legacy-1", source: "chat", sessionId: "shared-browser" }) + "\n");
  await importLegacyFixture(path.dirname(temp.patientsPath)); // #209: the one-time import, not startup
  const backups = createBackups({ patientsPath: temp.patientsPath, visitsPath: temp.visitsPath, dir: backupDir });
  const [legacy] = await backups.listChanges();
  assert.deepEqual(legacy.actor, { type: "unknown", id: null, clinicId: null, role: null });
  assert.equal(legacy.attribution, "legacy");
});

test("AUD-001 integration denies unauthenticated or request-supplied identity in OIDC mode", async (t) => {
  const provider = await startOidcProvider();
  const temp = await createTempStore();
  const entries = [];
  const running = await serve(createApp({ dataStore: temp.store, env: staffEnv(provider.issuer), allowLoopbackOIDCForTests: true,
    audit: createAudit({ sink: (entry) => entries.push(entry) }) }));
  t.after(async () => { await running.close(); await temp.close(); await provider.close(); });
  const result = await call(running.base, "/api/session", {
    method: "POST", headers: { Origin: "https://clinic.test", "X-Requested-With": "vet-agent", "Content-Type": "application/json" },
    body: { actor: { id: "attacker", clinicId: "south", role: "admin" } },
  });
  assert.equal(result.status, 401);
  assert.doesNotMatch(result.body, /attacker|south/);
  const denial = entries.find((entry) => entry.event === "api_activity" && entry.action === "api_access");
  assert.deepEqual(denial.actor, { type: "anonymous", id: null, clinicId: "north", role: null });
});

test("AUD-001 end-to-end verifies OIDC login and audits a server-mapped staff actor", async (t) => {
  const provider = await startOidcProvider();
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "QA Cat", species: "cat", owner: { name: null } }] });
  const entries = [];
  const session = {
    subscribe(listener) { this.listener = listener; return () => { this.listener = null; }; },
    async prompt() { this.listener?.({ type: "tool_execution_start", toolName: "list_patients", args: {} }); },
  };
  const running = await serve(createApp({
    dataStore: temp.store, env: staffEnv(provider.issuer), allowLoopbackOIDCForTests: true,
    audit: createAudit({ sink: (entry) => entries.push(entry) }),
    getSession: async () => session,
  }));
  t.after(async () => { await running.close(); await temp.close(); await provider.close(); });

  const home = await call(running.base, "/");
  assert.equal(home.status, 302);
  assert.equal(home.headers.location, "/auth/login");
  const login = await call(running.base, "/auth/login");
  assert.equal(login.status, 302);
  const stateCookie = login.headers["set-cookie"].find((cookie) => cookie.startsWith("__Host-vet-oidc="));
  const stateValue = /__Host-vet-oidc=([^;]+)/.exec(stateCookie)?.[1];
  assert.ok(stateValue);

  const authorize = new URL(login.headers.location);
  const authorized = await call(provider.issuer, `${authorize.pathname}${authorize.search}`);
  assert.equal(authorized.status, 302);
  const callback = new URL(authorized.headers.location);
  const callbackResult = await call(running.base, `${callback.pathname}${callback.search}`, { headers: { Cookie: `__Host-vet-oidc=${stateValue}` } });
  assert.equal(callbackResult.status, 302);
  const replay = await call(running.base, `${callback.pathname}${callback.search}`, { headers: { Cookie: `__Host-vet-oidc=${stateValue}` } });
  assert.equal(replay.status, 401);
  const sessionCookie = callbackResult.headers["set-cookie"].find((cookie) => cookie.startsWith("__Host-vet-staff="));
  assert.ok(sessionCookie);
  const cookieValue = /__Host-vet-staff=([^;]+)/.exec(sessionCookie)?.[1];

  const requestHeaders = { Cookie: `__Host-vet-staff=${cookieValue}`, Origin: "https://clinic.test", "X-Requested-With": "vet-agent", "Content-Type": "application/json" };
  const signedInHome = await call(running.base, "/", { headers: { Cookie: `__Host-vet-staff=${cookieValue}` } });
  assert.equal(signedInHome.status, 200);
  assert.match(signedInHome.body, /<!doctype html>/i);
  const created = await call(running.base, "/api/session", { method: "POST", headers: requestHeaders, body: { actor: { id: "spoofed", clinicId: "south" } } });
  assert.equal(created.status, 200);
  assert.equal((await call(running.base, "/api/patients", { headers: requestHeaders })).status, 200);
  assert.equal((await call(running.base, "/api/patients/p-1/contact", { headers: requestHeaders })).status, 200);
  const { sessionId } = JSON.parse(created.body);
  const chat = await call(running.base, "/api/chat", { method: "POST", headers: requestHeaders, body: { sessionId, message: "List the patients" } });
  assert.equal(chat.status, 200);
  const toolEvent = entries.find((entry) => entry.event === "tool_call");
  assert.deepEqual(toolEvent.actor, { type: "staff", id: "staff-1", clinicId: "north", role: "veterinarian" });
  assert.deepEqual(entries.find((entry) => entry.action === "patient_list_read").actor, toolEvent.actor);
  assert.deepEqual(entries.find((entry) => entry.action === "patient_contact_read").actor, toolEvent.actor);
  const logout = await call(running.base, "/api/logout", { method: "POST", headers: requestHeaders, body: {} });
  assert.equal(logout.status, 200);
  assert.equal((await call(running.base, "/api/patients", { headers: requestHeaders })).status, 401);
});

test("AUD-001 rejects an OIDC callback with an invalid ID-token signature", async (t) => {
  const provider = await startOidcProvider({ corruptSignature: true });
  const temp = await createTempStore();
  const running = await serve(createApp({ dataStore: temp.store, env: staffEnv(provider.issuer), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await running.close(); await temp.close(); await provider.close(); });
  const login = await call(running.base, "/auth/login");
  const state = /__Host-vet-oidc=([^;]+)/.exec(login.headers["set-cookie"].find((cookie) => cookie.startsWith("__Host-vet-oidc=")))?.[1];
  const authorize = new URL(login.headers.location);
  const authorized = await call(provider.issuer, `${authorize.pathname}${authorize.search}`);
  const callback = new URL(authorized.headers.location);
  const result = await call(running.base, `${callback.pathname}${callback.search}`, { headers: { Cookie: `__Host-vet-oidc=${state}` } });
  assert.equal(result.status, 401);
  assert.doesNotMatch(result.headers["set-cookie"].join(" "), /__Host-vet-staff=[^;]/);
});

test("AUD-001 integration attributes MCP stdio calls to its configured integration identity", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "MCP Cat", species: "cat" }] });
  t.after(() => temp.close());
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve("agent-home/mcp/server.js")],
    cwd: process.cwd(), stderr: "pipe",
    env: { ...process.env, VET_CLINIC_ID: "north", VET_DATA_DIR: path.dirname(temp.patientsPath), VET_MCP_INTEGRATION_ID: "mcp-qa" },
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const client = new Client({ name: "audit-identity-test", version: "1.0.0" });
  t.after(async () => { try { await client.close(); } catch {} });
  await client.connect(transport);
  const result = await client.callTool({ name: "list_patients", arguments: { actor: { type: "staff", id: "spoofed", clinicId: "south", role: "admin" }, clinicId: "south", initiator: { id: "spoofed" } } });
  assert.equal(result.isError, undefined);
  assert.match(JSON.stringify(result.content), /MCP Cat/);
  for (let i = 0; i < 20 && !stderr.includes("tool_call"); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const entry = stderr.split("\n").filter((line) => line.includes("tool_call")).map(JSON.parse)[0];
  assert.deepEqual(entry.actor, { type: "integration", id: "mcp-qa", clinicId: "north", role: "integration", scopes: ["propose", "read", "upload"] });
  const spoof = { actor: { id: "spoofed", clinicId: "south", role: "admin" }, clinicId: "south", initiator: { id: "spoofed" } };
  for (const [name, args] of [["find_patient", { id: "p-1" }], ["list_visits", {}]]) {
    assert.equal((await client.callTool({ name, arguments: { ...args, ...spoof } })).isError, undefined);
  }
  const events = await temp.store.listAuditEvents({ limit: 1000 });
  const tools = events.filter(event => event.action === "workflow.tool_start");
  assert.deepEqual(tools.map(event => event.metadata.tool), ["list_patients", "find_patient", "list_visits"]);
  for (const event of events.filter(event => event.runId === tools[0].runId)) {
    assert.deepEqual(event.actor, entry.actor);
    assert.deepEqual(event.initiator, entry.actor);
    assert.doesNotMatch(JSON.stringify(event), /spoofed|south/);
  }
  assert.equal((await temp.store.getClinicBinding()).authorityClinicId, "north");
});

for (const [claim, value] of [
  ["aud", "wrong-client"], ["nonce", "wrong-nonce"], ["iss", "https://wrong-issuer.test/"],
  ["exp", 1], ["sub", "oidc|unmapped"],
]) test(`#127 OIDC callback rejects overridden ${claim} and creates no session`, async (t) => {
  const provider = await startOidcProvider({ claims: { [claim]: value } });
  const temp = await createTempStore();
  const running = await serve(createApp({ dataStore: temp.store, env: staffEnv(provider.issuer), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await running.close(); await temp.close(); await provider.close(); });
  const login = await call(running.base, "/auth/login");
  const cookie = login.headers["set-cookie"].find(value => value.startsWith("__Host-vet-oidc=")).split(";")[0];
  const authorize = new URL(login.headers.location);
  const authorized = await call(provider.issuer, `${authorize.pathname}${authorize.search}`);
  const callback = new URL(authorized.headers.location);
  const result = await call(running.base, `${callback.pathname}${callback.search}`, { headers: { Cookie: cookie } });
  assert.equal(result.status, 401);
  assert.doesNotMatch((result.headers["set-cookie"] ?? []).join(" "), /__Host-vet-staff=[^;]/);
  const cookies = [cookie, ...(result.headers["set-cookie"] ?? []).map(value => value.split(";")[0])].join("; ");
  assert.equal((await call(running.base, "/api/patients", { headers: {
    Cookie: cookies, Origin: "https://clinic.test", "X-Requested-With": "vet-agent",
  } })).status, 401);
  assert.equal((await temp.store.listAuditEvents({ action: "staff_login" })).some(event => event.outcome === "success"), false);
});
