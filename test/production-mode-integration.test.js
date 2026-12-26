// #190 SEC-03a integration tests: the real app, real SQLite store, real approval gate, the real OIDC flow (loopback
// fixture provider) and the real stdio MCP server process. Each production refusal forces its code path.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTempStore, startTestApp } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createVeterinarianRoster } from "../lib/veterinarians.js";

const ANONYMOUS = Object.freeze({ type: "anonymous", id: null, clinicId: null, role: null });
const STAFF = Object.freeze({ type: "staff", id: "desk", clinicId: null, role: "staff" });
const MEDICATION = { name: "Carprofen 75 mg tablet", dosage: "2 mg/kg", frequency: "q12h", route: "oral", instructions: "Give with food" };

async function gateFixture(t, env) {
  const temp = await createTempStore({
    patients: [{ id: "p1", name: "Rex", species: "dog", owner: { name: "Owner One" } }],
    visits: [{ id: "visit", patientId: "p1", status: "checked-in", assignedVeterinarian: "Dr. Priya Nair", medications: [] }],
  });
  const rosterPath = path.join(temp.directory, "vets.json");
  await writeFile(rosterPath, JSON.stringify([{ id: "v1", name: "Dr. Priya Nair", staffId: "vet" }]));
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  gate.configurePrescribers({ env, roster: createVeterinarianRoster({ path: rosterPath }) });
  t.after(async () => { await gate.cancelAll(); await temp.close(); });
  const propose = async (tool, params) => {
    const done = gate.propose("s1", tool, params, "chat");
    let rows;
    while (!(rows = await gate.list("s1")).length) await new Promise(setImmediate);
    await gate.whenRecorded(rows[0].id);
    return { id: rows[0].id, done };
  };
  return { ...temp, gate, propose };
}

test("integration AC3: in production the approval gate refuses a reviewer who is not verified staff; nothing is saved", async (t) => {
  const f = await gateFixture(t, { VET_MODE: "production" });
  const { id } = await f.propose("upsert_patient", { id: "p1", breed: "Collie" });
  for (const reviewer of [ANONYMOUS, undefined, { type: "integration", id: "mcp", clinicId: null, role: "integration" }]) {
    await assert.rejects(f.gate.approve("s1", id, reviewer), (error) => error.code === "STAFF_REQUIRED" && error.status === 403 && error.expose === true);
  }
  assert.equal((await f.store.findPatient({ id: "p1" })).breed, undefined);
  // The same proposal is still pending, and a verified staff member can decide it.
  assert.equal(await f.gate.approve("s1", id, STAFF), true);
  assert.equal((await f.store.findPatient({ id: "p1" })).breed, "Collie");
});

test("integration AC3 regression: development keeps the anonymous local approval path", async (t) => {
  const f = await gateFixture(t, { VET_MODE: "development" });
  const { id } = await f.propose("upsert_patient", { id: "p1", breed: "Collie" });
  assert.equal(await f.gate.approve("s1", id, ANONYMOUS), true);
  assert.equal((await f.store.findPatient({ id: "p1" })).breed, "Collie");
});

test("integration AC5: in production a missing clinic identity is never local prescriber approval", async (t) => {
  const f = await gateFixture(t, { VET_MODE: "production" });
  const { id } = await f.propose("upsert_visit", { id: "visit", medications: [MEDICATION] });
  const status = await f.gate.prescriberStatus(id, ANONYMOUS);
  assert.equal(status.prescriberOnly, true);
  assert.equal(status.canApprove, false);
  assert.doesNotMatch(status.approvalMessage, /Local development approval/);
  // Even a staff veterinarian is refused: without a clinic there is no verified prescriber to match.
  const vet = { type: "staff", id: "vet", clinicId: null, role: "veterinarian" };
  assert.equal((await f.gate.prescriberStatus(id, vet)).canApprove, false);
  await assert.rejects(f.gate.approve("s1", id, vet), (error) => error.status === 403);
  assert.deepEqual((await f.store.listVisits())[0].medications, []);

  const summary = await f.propose("upsert_visit", { id: "visit", visitSummary: "Owner summary" });
  assert.equal((await f.gate.prescriberStatus(summary.id, ANONYMOUS)).canApprove, false);
});

test("integration AC5 regression: development keeps local prescriber approval without a clinic", async (t) => {
  const f = await gateFixture(t, { VET_MODE: "development" });
  const { id } = await f.propose("upsert_visit", { id: "visit", medications: [MEDICATION] });
  const status = await f.gate.prescriberStatus(id, ANONYMOUS);
  assert.equal(status.canApprove, true);
  assert.match(status.approvalMessage, /Local development approval/);
});

test("integration AC3: an app built in production mode without staff OIDC refuses to build", () => {
  assert.throws(() => createApp({ dataStore: null, env: { HOST: "127.0.0.1", VET_MODE: "production" } }), (error) =>
    /production/i.test(error.message) && /VET_OIDC_ISSUER/.test(error.message) && /VET_STAFF_MEMBERS/.test(error.message));
  assert.throws(() => createApp({ dataStore: null, env: { HOST: "127.0.0.1", VET_MODE: "staging" } }), /VET_MODE must be development or production/);
});

test("integration AC6: GET /api/config reports development mode to the browser", async (t) => {
  const clinic = await startTestApp({ env: { VET_MODE: "development" } });
  t.after(() => clinic.close());
  const response = await clinic.fetch("/api/config");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { mode: "development" });
});

// Production with the real OIDC flow: staff see mode production; anonymous callers reach neither config nor approval.
test("integration AC3/AC6: production requires a verified staff session for the approval routes and reports its mode", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p1", name: "Rex", species: "dog", owner: { name: "Owner" } }] });
  const provider = await startOidcProvider({ subject: "desk" });
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  server.on("request", createApp({ dataStore: temp.store, approvals: gate, allowLoopbackOIDCForTests: true, env: {
    HOST: "127.0.0.1", VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: provider.issuer,
    VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: `${url}/auth/callback`,
    VET_STAFF_MEMBERS: JSON.stringify([{ sub: "desk", id: "desk", role: "staff" }]),
  } }));
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await provider.close(); await temp.close(); });
  await temp.store.bindClinic("north");

  const anonymous = (route, body) => fetch(url + route, { method: body ? "POST" : "GET",
    headers: { Origin: url, "X-Requested-With": "vet-agent", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  for (const decision of ["approve", "reject"]) {
    const refused = await anonymous(`/api/actions/any/${decision}`, { sessionId: "s1" });
    assert.ok([401, 403].includes(refused.status), `anonymous ${decision} refused (${refused.status})`);
  }
  assert.ok([401, 403].includes((await anonymous("/api/config")).status));

  const login = await fetch(`${url}/auth/login`, { redirect: "manual" });
  const oidcCookie = login.headers.getSetCookie().find((c) => c.startsWith("__Host-vet-oidc=")).split(";")[0];
  const authorized = await fetch(login.headers.get("location"), { redirect: "manual" });
  const signed = await fetch(authorized.headers.get("location"), { redirect: "manual", headers: { Cookie: oidcCookie } });
  assert.equal(signed.status, 302);
  const Cookie = signed.headers.getSetCookie().find((c) => c.startsWith("__Host-vet-staff=")).split(";")[0];
  const config = await fetch(`${url}/api/config`, { headers: { Origin: url, Cookie, "X-Requested-With": "vet-agent" } });
  assert.equal(config.status, 200);
  assert.deepEqual(await config.json(), { mode: "production" });
});

async function mcp(t, temp, env) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VET_")));
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.resolve("agent-home/mcp/server.js")],
    cwd: temp.directory, stderr: "pipe", env: { ...clean, VET_DATA_DIR: path.dirname(temp.patientsPath), ...env } });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "production-mode-test", version: "1" });
  await client.connect(transport);
  t.after(() => client.close());
  return { client, stderr: () => stderr };
}

// #211 DEP-06: in production the MCP server refuses SQLite storage before it builds a store, so a production MCP
// process on SQLite never reaches its tools. It exits on its own with one line naming the migration tool.
function mcpRefusesProductionSqlite(temp, env) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VET_")));
  const result = spawnSync(process.execPath, [path.resolve("agent-home/mcp/server.js")], { cwd: temp.directory, encoding: "utf8",
    input: "", timeout: 30000, env: { ...clean, VET_DATA_DIR: path.dirname(temp.patientsPath), ...env } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^vet-clinic-mcp: refusing to start: .*VET_STORAGE must be postgres in production.*npm run migrate:sqlite-to-pg/m);
}

// #208 DEP-03 replaces #190's development-only opt-in: unscoped MCP writes are refused in every mode, and the removed
// variable changes nothing.
for (const [label, env] of [
  ["VET_MODE=production", { VET_MODE: "production", VET_MCP_DIRECT_WRITES: "true" }],
  ["no VET_MODE (fails closed)", { VET_MCP_DIRECT_WRITES: "true" }],
  ["VET_MODE=development (#208: the opt-in is removed)", { VET_MODE: "development", VET_MCP_DIRECT_WRITES: "true" }],
]) {
  test(`integration AC4: the MCP server refuses unscoped direct writes with ${label}`, async (t) => {
    const temp = await createTempStore();
    t.after(() => temp.close());
    if (env.VET_MODE === "production") {
      mcpRefusesProductionSqlite(temp, env);
      assert.equal((await temp.store.listPatients()).length, 0);
      return;
    }
    const f = await mcp(t, temp, env);
    const result = await f.client.callTool({ name: "upsert_patient", arguments: { name: "Prod Dog", species: "dog" } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /clinic identity/i);
    assert.equal((await temp.store.listPatients()).length, 0);
    assert.doesNotMatch(f.stderr(), /direct writes enabled/i);
  });
}

// F1 (Codex round 10): bulk_intake is an MCP write entry point too; without a clinic it is refused (#208: in every mode).
for (const [label, env] of [
  ["VET_MODE=production", { VET_MODE: "production" }],
  ["VET_MODE=production and the direct-write opt-in", { VET_MODE: "production", VET_MCP_DIRECT_WRITES: "true" }],
  ["no VET_MODE (fails closed)", {}],
  ["VET_MODE=development (#208)", { VET_MODE: "development" }],
]) {
  test(`integration AC4: the MCP server refuses unscoped bulk_intake with ${label}; the patient count is unchanged`, async (t) => {
    const temp = await createTempStore({ patients: [{ id: "p-existing", name: "Existing Cat", species: "cat" }] });
    t.after(() => temp.close());
    if (env.VET_MODE === "production") {
      mcpRefusesProductionSqlite(temp, env);
      assert.deepEqual((await temp.store.listPatients()).map((patient) => patient.id), ["p-existing"]);
      return;
    }
    const f = await mcp(t, temp, env);
    const result = await f.client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content: "name,species\nProd Dog,dog\n" } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /clinic identity/i);
    assert.deepEqual((await temp.store.listPatients()).map((patient) => patient.id), ["p-existing"]);
  });
}

test("integration AC4 regression (#208): clinic-scoped bulk_intake still commits ordinary rows in development", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const f = await mcp(t, temp, { VET_MODE: "development", VET_CLINIC_ID: "north", VET_MCP_INTEGRATION_ID: "mcp", VET_MCP_PERMISSIONS: "upload" });
  const result = await f.client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content: "name,species\nDev Dog,dog\n" } });
  assert.equal(result.isError, undefined);
  assert.equal((await temp.store.listPatients()).length, 1);
});

// F4 (Codex round 10): outside the Node test runner a missing VET_MODE is never development, for any embedder.
test("integration AC3/AC5: a separate launcher embedding createApp and the gate with env {} gets production behaviour", async () => {
  const launcher = fileURLToPath(new URL("./helpers/embedded-launcher.js", import.meta.url));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VET_") && key !== "NODE_TEST_CONTEXT"));
  const { stdout } = await promisify(execFile)(process.execPath, [launcher], { env, timeout: 30000 });
  const result = JSON.parse(stdout.trim().split("\n").at(-1));
  assert.equal(result.testRunner, false);
  assert.equal(result.app, "refused", "no anonymous app is built without a mode");
  assert.match(result.appMessage, /Production mode refuses to start/);
  assert.match(result.appMessage, /VET_OIDC_ISSUER/);
  assert.equal(result.approveCode, "STAFF_REQUIRED", "anonymous approval is refused");
  assert.equal(result.breed, null, "nothing was saved");
});
