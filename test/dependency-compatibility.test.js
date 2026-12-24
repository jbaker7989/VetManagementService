// #67 integration: the INSTALLED dependency tree, resolved the way Node resolves it from each consumer,
// carries no version affected by a compatibly fixable advisory and matches the committed lock exactly,
// and the installed MCP SDK + zod still work across the SDK's real client/server protocol boundary
// against the project's real store with synthetic clinic records.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { listPatientsForModel, findPatientForModel, toDataBlock } from "../lib/modelViews.js";
import { createSessionTools } from "../lib/tools.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
const seed = { patients: [{ id: "p-67", name: "Synthetic Pip", species: "cat", owner: { name: "Rowan Example", phone: "555-0167", email: "rowan@example.test" } }] };
const CONTACTS = ["555-0167", "rowan@example.test"];

// Node's package lookup: <dir>/node_modules/<name>, then each parent directory, never above ROOT.
function installedFrom(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "node_modules", name, "package.json");
    if (existsSync(manifest)) return { dir: path.dirname(manifest), version: JSON.parse(readFileSync(manifest, "utf8")).version };
    if (dir === ROOT || dir === path.dirname(dir) || path.relative(ROOT, dir).startsWith("..")) return null;
  }
}

const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(/[-+]/)[0].split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};

// consumer chain → the package that consumer actually loads, and the first fixed version (current advisories,
// plus the pre-#67 fixes kept as regression guards).
const CHAINS = [
  [[], "@modelcontextprotocol/sdk", "1.32.0"],
  [["express"], "body-parser", "2.4.0"],
  [["@modelcontextprotocol/sdk", "express"], "body-parser", "2.4.0"],
  [["@modelcontextprotocol/sdk", "ajv"], "fast-uri", "3.1.9"],
  [["@modelcontextprotocol/sdk"], "hono", "4.13.26"],
  [["@modelcontextprotocol/sdk"], "@hono/node-server", "2.1.6"],
  [["@modelcontextprotocol/sdk", "express-rate-limit"], "ip-address", "10.7.4"],
  [["@earendil-works/pi-coding-agent"], "minimatch", "11.0.10"],
  [["express"], "proxy-addr", "2.0.8"],
  [["express"], "qs", "6.16.1"],
  [["express", "body-parser"], "qs", "6.16.1"],
];

test("67 integration AC2/AC4: packages loaded by express, the MCP SDK and pi resolve to fixed versions", () => {
  const loaded = [];
  for (const [chain, target, firstFixed] of CHAINS) {
    let dir = ROOT;
    for (const consumer of chain) {
      const found = installedFrom(dir, consumer);
      assert.ok(found, `${consumer} is installed`);
      dir = found.dir;
    }
    const resolved = installedFrom(dir, target);
    const label = [...chain, target].join(" > ");
    assert.ok(resolved, `${label} is installed`);
    loaded.push(`${label}@${resolved.version}`);
  }
  const vulnerable = CHAINS.map(([, , firstFixed], i) => [loaded[i], firstFixed])
    .filter(([entry, firstFixed]) => cmp(entry.slice(entry.lastIndexOf("@") + 1), firstFixed) < 0)
    .map(([entry, firstFixed]) => `${entry} (fixed in ${firstFixed})`);
  assert.deepEqual(vulnerable, [], "every loaded copy is at or above its first fixed version");
});

test("67 integration AC1: the installed production tree is exactly the committed lock (npm ci reproducibility)", () => {
  const mismatched = [];
  let checked = 0;
  for (const [location, node] of Object.entries(lock.packages)) {
    if (location === "" || node.dev || node.link || node.optional) continue;
    const manifest = path.join(ROOT, location, "package.json");
    if (!existsSync(manifest)) { mismatched.push(`${location} missing`); continue; }
    const installed = JSON.parse(readFileSync(manifest, "utf8")).version;
    if (installed !== node.version) mismatched.push(`${location} installed ${installed}, locked ${node.version}`);
    checked++;
  }
  assert.ok(checked > 100, `checked ${checked} production packages`);
  assert.deepEqual(mismatched, [], "run npm ci: node_modules diverges from package-lock.json");
});

test("67 integration AC4: the installed MCP SDK serves, lists and invokes tools against the real store", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const server = new McpServer({ name: "dependency-compat", version: "1.0.0" });
  server.registerTool("list_patients", { title: "List Patients", description: "List patients", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: toDataBlock(await listPatientsForModel(temp.store)) }] }));
  server.registerTool("find_patient", { title: "Find Patient", description: "Find a patient", inputSchema: { id: z.string().min(1) } },
    async ({ id }) => ({ content: [{ type: "text", text: toDataBlock(await findPatientForModel(temp.store, { id })) }] }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "dependency-compat-client", version: "1.0.0" });
  const protocolErrors = [];
  client.onerror = (error) => protocolErrors.push(error.message);
  await server.connect(serverSide);
  await client.connect(clientSide);
  t.after(async () => { await client.close(); await server.close(); });

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["find_patient", "list_patients"]);
  const find = tools.find((tool) => tool.name === "find_patient");
  assert.equal(find.inputSchema.type, "object");
  assert.deepEqual(find.inputSchema.required, ["id"], "zod 4 input schemas still convert through the installed SDK");

  const listed = await client.callTool({ name: "list_patients", arguments: {} });
  assert.equal(listed.isError, undefined);
  const text = listed.content[0].text;
  assert.match(text, /Synthetic Pip/);
  for (const contact of CONTACTS) assert.equal(text.includes(contact), false, `model views do not disclose ${contact}`);
  const found = await client.callTool({ name: "find_patient", arguments: { id: "p-67" } });
  assert.match(found.content[0].text, /Synthetic Pip/);
  for (const contact of CONTACTS) assert.equal(found.content[0].text.includes(contact), false);

  const empty = await client.callTool({ name: "find_patient", arguments: { id: "" } });
  assert.equal(empty.isError, true, "the installed SDK still validates tool input (empty id)");
  const wrongType = await client.callTool({ name: "find_patient", arguments: { id: 67 } });
  assert.equal(wrongType.isError, true, "the installed SDK still validates tool input (wrong type)");
  const missing = await client.callTool({ name: "find_patient", arguments: {} });
  assert.equal(missing.isError, true, "the installed SDK still validates tool input (missing field)");
  await assert.rejects(client.callTool({ name: "no_such_tool", arguments: {} }).then((r) => { if (r.isError) throw new Error("tool error"); }),
    "an unknown tool is refused");
  assert.deepEqual(protocolErrors, []);
});

test("67 integration AC4: the SDK zod bridge and the agent's session tools still build with the installed pi/SDK/zod", () => {
  const schema = toJsonSchemaCompat(z.object({ id: z.string(), limit: z.number().int().optional() }));
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["id"]);
  assert.equal(schema.properties.limit.type, "integer");
  const tools = createSessionTools({ store: {}, approvals: {}, workflow: null, sessionId: "s-67", context: "chat", actor: null, currentRun: () => null });
  const names = tools.map((tool) => tool.name);
  for (const name of ["find_patient", "list_patients", "list_visits", "upsert_patient", "upsert_visit"]) assert.ok(names.includes(name), `${name} session tool builds`);
  for (const tool of tools) assert.equal(tool.parameters.type, "object", `${tool.name} parameters are an object schema`);
});
