// #69 e2e through the real stdio MCP server (agent-home/mcp/server.js), spawned by the installed SDK client:
// - AC3: tools/list returns exactly the snapshotted input schemas (test/fixtures/tool-schemas/mcp-tools.json), and the
//   cents rule the JSON Schema cannot carry is still enforced by the server's zod validation.
// - AC4: 100,000 cost lines to upsert_visit and 100,000 rows to bulk_intake are refused by their limits within 2 s,
//   nothing is written, and the server keeps answering.
import test from "node:test";
import { devServerEnv } from "./helpers/serverEnv.js";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTempStore } from "./helpers/app.js";
import { matchToolSchemaSnapshot } from "./helpers/toolSchemaSnapshot.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const OVERSIZED = 100_000;
const seed = { patients: [{ id: "p-69", name: "Synthetic Biscuit", species: "dog", owner: { name: "Example Owner" } }],
  visits: [{ id: "v-69", patientId: "p-69", status: "checked-in", assignedVeterinarian: "Dr. Priya Nair" }] };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$|ANTHROPIC|OPENAI|AWS_|GOOGLE|PI_|NPM_CONFIG_)/i.test(key)));
const text = (result) => result.content.map((c) => c.text).join("\n");

async function mcp(t) {
  const temp = await createTempStore(seed);
  const transport = new StdioClientTransport({ command: process.execPath, args: [MCP_SERVER], cwd: temp.directory, stderr: "pipe",
    // #208: MCP writes need a clinic identity, so the upload row limit is reached only by a clinic-scoped process.
    env: devServerEnv({ ...cleanEnv(), VET_DATA_DIR: path.dirname(temp.patientsPath), VET_CLINIC_ID: "north", VET_MCP_INTEGRATION_ID: "mcp" }) });
  let stderr = "";
  transport.stderr.on("data", (chunk) => { stderr += chunk; });
  const client = new Client({ name: "zod4-e2e", version: "1" });
  try { await client.connect(transport); }
  catch (error) { await temp.close(); throw Object.assign(error, { message: `${error.message}\n${stderr}` }); }
  t.after(async () => { await client.close(); await temp.close(); });
  const timed = async (name, args) => {
    const started = performance.now();
    const result = await client.callTool({ name, arguments: args });
    return { result, ms: performance.now() - started };
  };
  return { client, temp, timed };
}

test("69 e2e AC3: the MCP server lists exactly the snapshotted tool input schemas", async (t) => {
  const { client } = await mcp(t);
  const { tools } = await client.listTools();
  const schemas = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema]).sort(([a], [b]) => a.localeCompare(b)));
  assert.deepEqual(Object.keys(schemas), ["bulk_intake", "find_patient", "list_patients", "list_visits", "upsert_patient", "upsert_visit"]);
  matchToolSchemaSnapshot("mcp-tools", schemas);
});

test("69 e2e AC3: the MCP server still refuses a cost amount that is not whole cents", async (t) => {
  const { temp, timed } = await mcp(t);
  const { result } = await timed("upsert_visit", { id: "v-69", costs: [{ item: "Exam", amount: 12.345, type: "vet-fee" }] });
  assert.equal(result.isError, true);
  assert.match(text(result), /whole cents/);
  assert.equal((await temp.store.listVisits())[0].costs, undefined);
});

test("69 e2e AC4: 100,000 cost lines and 100,000 upload rows are refused by their limits in bounded time", async (t) => {
  const { client, temp, timed } = await mcp(t);
  const costs = Array.from({ length: OVERSIZED }, (_, i) => ({ item: `Line ${i}`, amount: 1, type: "other" }));
  const visit = await timed("upsert_visit", { id: "v-69", costs });
  assert.equal(visit.result.isError, true);
  assert.match(text(visit.result), /too_big|at most 51|<=51/i);
  assert.ok(visit.ms < 2000, `upsert_visit answered in ${Math.round(visit.ms)} ms`);

  const rows = await timed("bulk_intake", { filename: "rows.json", content: JSON.stringify(Array.from({ length: OVERSIZED }, () => ({}))) });
  assert.equal(rows.result.isError, true);
  assert.match(text(rows.result), /Uploads are limited to 500 rows/);
  assert.ok(rows.ms < 2000, `bulk_intake answered in ${Math.round(rows.ms)} ms`);

  assert.equal((await temp.store.listVisits())[0].costs, undefined, "nothing was written");
  assert.equal((await temp.store.listPatients()).length, 1);
  const { tools } = await client.listTools();
  assert.ok(tools.length > 0, "the server is still answering");
});
