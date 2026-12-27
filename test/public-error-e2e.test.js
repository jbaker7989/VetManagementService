// #87 e2e: the real MCP stdio server, over the real SDK client, with a store that fails with raw driver text. The MCP
// client sees only fixed text; the operator log (stderr) gets the reason code. Deliberate client-facing errors
// (bad upload content, missing permission, the unscoped-write refusal) still reach the client, value-free.
import test from "node:test";
import { devServerEnv } from "./helpers/serverEnv.js";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const HOOKS = path.join(ROOT, "test/helpers/failing-store-hooks.js");
const LEAK = /SQLITE_IOERR|\/var\/lib|clinic\.db/;
const GENERIC = "Error: The request could not be completed. Nothing was saved.";
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$)/.test(key)));
const text = (result) => result.content.map((part) => part.text).join("");
// #208: a clinic-scoped MCP process without approval API settings: reads and bulk intake, no upserts.
const CLINIC = Object.freeze({ VET_CLINIC_ID: "north", VET_MCP_INTEGRATION_ID: "mcp-qa" });

async function connect(t, temp, env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["--import", HOOKS, MCP_SERVER], cwd: ROOT, stderr: "pipe",
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath), ...env }),
  });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "public-error-e2e", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  return { client, stderr: () => stderr, protocolErrors };
}

test("e2e AC2/AC3: an MCP read whose store fails with SQLITE_IOERR returns fixed text and logs the reason code", async (t) => {
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat" }] });
  t.after(() => temp.close());
  const { client, stderr, protocolErrors } = await connect(t, temp, { VET_TEST_STORE_FAULTS: "listPatients,findPatient" });
  for (const [name, args] of [["list_patients", {}], ["find_patient", { id: "p-1" }]]) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, JSON.stringify(result));
    assert.equal(text(result), GENERIC);
    assert.doesNotMatch(JSON.stringify(result), LEAK);
  }
  assert.deepEqual(protocolErrors, []);
  await client.close();
  assert.match(stderr(), /mcp tool list_patients: hidden from client \(io_error\) class=Error correlationId=[a-f0-9-]{36}/);
  assert.match(stderr(), /mcp tool find_patient: hidden from client \(io_error\) class=Error correlationId=[a-f0-9-]{36}/);
  assert.doesNotMatch(stderr(), LEAK);
});

test("e2e AC2/AC3: an MCP bulk intake whose row writes fail shows a fixed row reason", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  // #208: bulk intake needs a clinic identity; the clinic-scoped path still commits ordinary rows.
  const { client, stderr } = await connect(t, temp, { VET_TEST_STORE_FAULTS: "upsertPatient", ...CLINIC });
  const result = await client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content: "name,species\nMiso,cat\n,cat\n" } });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const body = text(result);
  assert.match(body, /this row could not be read/);
  assert.match(body, /name and species are required/, "the zod validation message for row 2 still shows");
  assert.doesNotMatch(body, LEAK);
  await client.close();
  assert.match(stderr(), /upload row: hidden from client \(io_error\)/);
  assert.deepEqual(await temp.store.listPatients(), []);
});

test("e2e AC1: deliberate MCP errors still reach the client, without echoing uploaded content", async (t) => {
  const temp = await createTempStore();
  t.after(() => temp.close());
  const local = await connect(t, temp);
  // #208: the unscoped refusal (every write tool, every mode) is a deliberate message that names the replacement.
  const refused = await local.client.callTool({ name: "upsert_patient", arguments: { name: "Dog", species: "dog" } });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /^Error: MCP writes need a clinic identity: set VET_CLINIC_ID/);
  const unscopedBulk = await local.client.callTool({ name: "bulk_intake", arguments: { filename: "rows.json", content: '[{"name": "Secret Pet Name"}]' } });
  assert.equal(text(unscopedBulk), text(refused));
  assert.doesNotMatch(text(unscopedBulk), /Secret Pet Name/);
  await local.client.close();

  const scoped = await connect(t, temp, CLINIC);
  const invalidJson = await scoped.client.callTool({ name: "bulk_intake", arguments: { filename: "rows.json", content: '[{"name": "Secret Pet Name", ' } });
  assert.equal(invalidJson.isError, true);
  assert.equal(text(invalidJson), "Error: Content is not valid JSON");
  assert.doesNotMatch(text(invalidJson), /Secret Pet Name/);
  const empty = await scoped.client.callTool({ name: "bulk_intake", arguments: { filename: "rows.json", content: "[]" } });
  assert.equal(text(empty), "Error: No records found in file");
  await scoped.client.close();

  const readOnly = await connect(t, temp, { ...CLINIC, VET_MCP_PERMISSIONS: "read" });
  const denied = await readOnly.client.callTool({ name: "bulk_intake", arguments: { filename: "rows.csv", content: "name,species\nMiso,cat\n" } });
  assert.equal(denied.isError, true);
  assert.equal(text(denied), "Error: Permission upload required");
});

// --- #87 follow-up: deliberate, value-free errors reach the MCP client again ---

test("e2e follow-up: MCP shows the removed opt-in's refusal and the approval API's fixed text", async (t) => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const temp = await createTempStore({ patients: [{ id: "p-1", name: "Synthetic Cat", species: "cat" }] });
  t.after(() => temp.close());

  // #208: the former direct-write opt-in no longer reaches the store; the client gets the fixed refusal and nothing changes.
  const direct = await connect(t, temp, { VET_MCP_DIRECT_WRITES: "true" });
  const missing = await direct.client.callTool({ name: "upsert_patient", arguments: { id: "p-missing", name: "Ghost" } });
  assert.equal(missing.isError, true);
  assert.match(text(missing), /^Error: MCP writes need a clinic identity/);
  assert.doesNotMatch(text(missing), /p-missing|Ghost/);
  assert.deepEqual((await temp.store.listPatients()).map((patient) => patient.id), ["p-1"]);
  await direct.client.close();

  // Clinic mode: identity verifies, but the approval API then fails; the client gets its fixed text.
  const api = createServer((req, res) => {
    if (req.url === "/api/me") { res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ integration: { id: "mcp-qa", clinicId: "north" } })); }
    res.statusCode = 500; res.end("internal detail /var/lib/secret");
  }).listen(0, "127.0.0.1");
  await once(api, "listening");
  t.after(() => new Promise((resolve) => api.close(resolve)));
  const clinic = await connect(t, temp, {
    VET_CLINIC_ID: "north", VET_MCP_INTEGRATION_ID: "mcp-qa", VET_MCP_API_URL: `http://127.0.0.1:${api.address().port}/`, VET_MCP_API_TOKEN: "t".repeat(40),
  });
  const proposed = await clinic.client.callTool({ name: "upsert_patient", arguments: { name: "Dog", species: "dog" } });
  assert.equal(proposed.isError, true);
  assert.equal(text(proposed), "Error: MCP approval API unavailable; no direct write was attempted");
  assert.doesNotMatch(JSON.stringify(proposed), /\/var\/lib|internal detail/);
});
