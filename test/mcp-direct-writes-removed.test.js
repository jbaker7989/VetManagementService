// #208 DEP-03: VET_MCP_DIRECT_WRITES is removed. Every MCP write needs a clinic identity and the staff approval gate
// (#78), in every mode; setting the old variable logs one startup error naming the replacement and changes nothing.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { once } from "node:events";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTempStore } from "./helpers/app.js";
import { startOidcProvider } from "./helpers/oidc-provider.js";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createVeterinarianRoster } from "../lib/veterinarians.js";
import * as startupChecks from "../lib/startupChecks.js";

const REPLACEMENT = /clinic identity.*VET_CLINIC_ID.*staff approval/i;
const REMOVED = /VET_MCP_DIRECT_WRITES has been removed and is ignored/;
const WRITES = [
  ["upsert_patient", { name: "Unapproved Dog", species: "dog" }],
  ["upsert_visit", { patientId: "p-existing", reason: "Unapproved visit" }],
  ["bulk_intake", { filename: "rows.csv", content: "name,species\nUnapproved Dog,dog\n" }],
];
const text = (result) => result.content?.[0]?.text ?? "";

async function mcp(t, temp, env = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VET_")));
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.resolve("agent-home/mcp/server.js")],
    cwd: temp.directory, stderr: "pipe", env: { ...clean, VET_DATA_DIR: path.dirname(temp.patientsPath), ...env } });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "dep03-test", version: "1" });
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

// --- Unit ---

test("unit AC2: the removed-variable check is true for any non-blank value and false when unset or blank", () => {
  assert.equal(typeof startupChecks.mcpDirectWritesSet, "function");
  for (const value of ["true", "false", "1", " yes "]) assert.equal(startupChecks.mcpDirectWritesSet({ VET_MCP_DIRECT_WRITES: value }), true, value);
  for (const env of [{}, { VET_MCP_DIRECT_WRITES: "" }, { VET_MCP_DIRECT_WRITES: "  " }]) assert.equal(startupChecks.mcpDirectWritesSet(env), false);
});

test("unit AC1/AC2: the refusal and the startup error name the replacement and carry no values", () => {
  assert.match(startupChecks.MCP_WRITE_NEEDS_CLINIC, REPLACEMENT);
  assert.match(startupChecks.MCP_WRITE_NEEDS_CLINIC, /Nothing was saved/);
  assert.match(startupChecks.MCP_DIRECT_WRITES_REMOVED, REMOVED);
  for (const name of ["VET_CLINIC_ID", "VET_MCP_INTEGRATION_ID", "VET_MCP_API_URL", "VET_MCP_API_TOKEN"]) {
    assert.match(startupChecks.MCP_DIRECT_WRITES_REMOVED, new RegExp(name));
  }
  assert.match(startupChecks.MCP_DIRECT_WRITES_REMOVED, /proposal/);
});

test("unit AC4: production no longer lists VET_MCP_DIRECT_WRITES (the MCP server cannot honour it)", () => {
  assert.equal("directMcpWritesRequested" in startupChecks, false);
  const ready = { VET_MODE: "production", VET_CLINIC_ID: "north", VET_OIDC_ISSUER: "https://issuer.example", VET_OIDC_CLIENT_ID: "client",
    VET_OIDC_REDIRECT_URI: "https://clinic.example/auth/callback", VET_STAFF_MEMBERS: JSON.stringify([{ sub: "s", id: "vet", role: "veterinarian" }]) };
  assert.deepEqual(startupChecks.productionProblems({ ...ready, VET_MCP_DIRECT_WRITES: "true" }), []);
  assert.equal(startupChecks.assertOperatingMode({ ...ready, VET_MCP_DIRECT_WRITES: "true" }), "production");
});

// --- Integration: the real stdio MCP server against a real SQLite store ---

for (const [modeLabel, modeEnv] of [["development", { VET_MODE: "development" }], ["production", { VET_MODE: "production" }], ["no VET_MODE", {}]]) {
  for (const [varLabel, varEnv] of [["unset", {}], ["set to true", { VET_MCP_DIRECT_WRITES: "true" }]]) {
    test(`integration AC1/AC2: every unscoped MCP write is refused (${modeLabel}, VET_MCP_DIRECT_WRITES ${varLabel})`, async (t) => {
      const temp = await createTempStore({ patients: [{ id: "p-existing", name: "Existing Cat", species: "cat" }] });
      t.after(() => temp.close());
      if (modeEnv.VET_MODE === "production") {
        mcpRefusesProductionSqlite(temp, { ...modeEnv, ...varEnv });
        assert.deepEqual((await temp.store.listPatients()).map((patient) => patient.id), ["p-existing"]);
        assert.deepEqual(await temp.store.listVisits(), []);
        return;
      }
      const f = await mcp(t, temp, { ...modeEnv, ...varEnv });
      for (const [tool, args] of WRITES) {
        const result = await f.client.callTool({ name: tool, arguments: args });
        assert.equal(result.isError, true, tool);
        assert.match(text(result), REPLACEMENT, tool);
        assert.doesNotMatch(text(result), /Unapproved|DIRECT_WRITES=true/, tool);
      }
      assert.deepEqual((await temp.store.listPatients()).map((patient) => patient.id), ["p-existing"]);
      assert.deepEqual(await temp.store.listVisits(), []);
      const denied = (await temp.store.listAuditEvents({ limit: 1000 }))
        .filter((event) => event.action === "workflow.tool_result" && event.outcome === "denied" && event.metadata?.reason === "unauthenticated");
      assert.equal(denied.length, WRITES.length);
      assert.equal((await f.client.callTool({ name: "list_patients", arguments: {} })).isError, undefined, "reads still work");
      const errors = f.stderr().split("\n").filter((line) => REMOVED.test(line));
      assert.equal(errors.length, varEnv.VET_MCP_DIRECT_WRITES ? 1 : 0, f.stderr());
      assert.doesNotMatch(f.stderr(), /direct writes enabled/i);
    });
  }
}

test("integration AC2: the startup error never echoes the variable's value", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const f = await mcp(t, temp, { VET_MODE: "development", VET_MCP_DIRECT_WRITES: "secret-looking-value" });
  await f.client.callTool({ name: "list_patients", arguments: {} });
  assert.match(f.stderr(), REMOVED);
  assert.ok(!f.stderr().includes("secret-looking-value"));
});

// --- End-to-end: real MCP process, real app over HTTP with OIDC staff sign-in and the real approval gate ---

const token = "c".repeat(40);
test("e2e AC2/AC3: with the old variable set, a clinic-scoped MCP upsert still waits in the staff queue and saves only on approval", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p", name: "Dog", species: "dog", owner: { name: "Owner" } }] });
  const provider = await startOidcProvider({ subject: "vet" });
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const rosterPath = path.join(temp.directory, "vets.json");
  await writeFile(rosterPath, JSON.stringify([{ id: "vet1", name: "Dr. Priya Nair", staffId: "vet" }]));
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 10000 });
  server.on("request", createApp({ dataStore: temp.store, approvals: gate, veterinarians: createVeterinarianRoster({ path: rosterPath }),
    allowLoopbackOIDCForTests: true, env: { HOST: "127.0.0.1", VET_MODE: "development", VET_CLINIC_ID: "north",
      VET_API_CLIENTS: JSON.stringify([{ id: "mcp", sha256: createHash("sha256").update(token).digest("hex"), permissions: ["propose"] }]),
      VET_OIDC_ISSUER: provider.issuer, VET_OIDC_CLIENT_ID: "vet-test-client", VET_OIDC_REDIRECT_URI: `${url}/auth/callback`,
      VET_STAFF_MEMBERS: JSON.stringify([{ sub: "vet", id: "vet", role: "veterinarian" }]) } }));
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await provider.close(); await temp.close(); });

  const login = await fetch(`${url}/auth/login`, { redirect: "manual" });
  const oidcCookie = login.headers.getSetCookie().find((c) => c.startsWith("__Host-vet-oidc=")).split(";")[0];
  const authorized = await fetch(login.headers.get("location"), { redirect: "manual" });
  const signed = await fetch(authorized.headers.get("location"), { redirect: "manual", headers: { Cookie: oidcCookie } });
  const Cookie = signed.headers.getSetCookie().find((c) => c.startsWith("__Host-vet-staff=")).split(";")[0];
  const browser = (route, body) => fetch(url + route, { method: body ? "POST" : "GET",
    headers: { Origin: url, Cookie, "X-Requested-With": "vet-agent", "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const sessionId = (await (await browser("/api/session", {})).json()).sessionId;

  const f = await mcp(t, temp, { VET_MODE: "development", VET_MCP_DIRECT_WRITES: "true", VET_CLINIC_ID: "north",
    VET_MCP_INTEGRATION_ID: "mcp", VET_MCP_API_URL: url, VET_MCP_API_TOKEN: token });
  assert.equal(f.stderr().split("\n").filter((line) => REMOVED.test(line)).length, 1, f.stderr());
  const pending = f.client.callTool({ name: "upsert_patient", arguments: { name: "Proposed Dog", species: "dog" } });
  let action;
  for (let n = 0; n < 500 && !action; n++) {
    action = (await (await browser(`/api/actions?sessionId=${sessionId}`)).json())[0];
    if (!action) await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(action?.source, "integration");
  assert.deepEqual((await temp.store.listPatients()).map((p) => p.name), ["Dog"], "nothing is saved before approval");
  assert.equal((await browser(`/api/actions/${action.id}/approve`, { sessionId })).status, 200);
  const result = await pending;
  assert.equal(result.isError, undefined, text(result));
  assert.match(text(result), /approved/);
  assert.deepEqual((await temp.store.listPatients()).map((p) => p.name).sort(), ["Dog", "Proposed Dog"]);
});
