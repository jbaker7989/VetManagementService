// #89 MCP END-TO-END: the real stdio MCP server (agent-home/mcp/server.js) driven by the real SDK client. When
// find_patient by name matches several patients it returns the redacted ambiguous candidate list, and the durable
// workflow.tool_result records every candidate id as disclosed (as the chat tool does); a single match records its
// id. The tool description tells the client about the ambiguous result. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { WORKFLOW_ACTIONS } from "../lib/workflowAudit.js";
import { createTempStore } from "./helpers/app.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MCP_SERVER = path.join(ROOT, "agent-home/mcp/server.js");
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VET_|OIDC|BACKUP_|APPROVAL_|HOST$|PORT$)/.test(key)));
const contact = { phone: "555-0100", email: "owner@example.test", address: "1 Test Lane" };
const PATIENTS = Object.freeze([
  { id: "p-0001", name: "Max", species: "dog", breed: "Beagle", owner: { name: "Ann Synthetic", ...contact } },
  { id: "p-0002", name: "Max", species: "rabbit", breed: "Lop", owner: { name: "Ann Synthetic", ...contact } },
  { id: "p-0003", name: "Max", species: "cat", breed: "Tabby", owner: { name: "Bob Example", ...contact } },
]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dataOf = (result) => JSON.parse(result.content.map((part) => part.text).join("").split("\n")[2]);

test("#89 MCP e2e AC1/AC3.a/AC3.d: an ambiguous MCP find_patient returns redacted candidates and records every candidate id as disclosed", async (t) => {
  const temp = await createTempStore({ patients: structuredClone(PATIENTS) });
  t.after(() => temp.close());
  const env = { ...cleanEnv(), VET_CLINIC_ID: "north", VET_DATA_DIR: path.dirname(temp.patientsPath), VET_MCP_INTEGRATION_ID: "mcp-89" };
  const transport = new StdioClientTransport({ command: process.execPath, args: [MCP_SERVER], cwd: ROOT, stderr: "pipe", env });
  transport.stderr.on("data", () => {});
  const client = new Client({ name: "ambiguous-mcp-e2e", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));

  const { tools } = await client.listTools();
  const description = tools.find((tool) => tool.name === "find_patient").description;

  const all = dataOf(await client.callTool({ name: "find_patient", arguments: { name: "max" } }));
  assert.deepEqual(all, { ambiguous: true, candidates: [
    { id: "p-0001", species: "dog", breed: "Beagle", ownerFirstName: "Ann" },
    { id: "p-0002", species: "rabbit", breed: "Lop", ownerFirstName: "Ann" },
    { id: "p-0003", species: "cat", breed: "Tabby", ownerFirstName: "Bob" },
  ] });
  const sameOwner = dataOf(await client.callTool({ name: "find_patient", arguments: { name: "Max", ownerName: "Ann Synthetic" } }));
  assert.deepEqual(sameOwner.candidates.map((c) => c.id), ["p-0001", "p-0002"]);
  const single = dataOf(await client.callTool({ name: "find_patient", arguments: { name: "Max", ownerName: "Bob Example" } }));
  assert.equal(single.id, "p-0003");
  assert.doesNotMatch(JSON.stringify([all, sameOwner, single]), /Synthetic|555-0100|owner@example|Test Lane/);
  await client.close();

  let events = [];
  for (let i = 0; i < 300 && !events.some((e) => e.action === WORKFLOW_ACTIONS.runEnd); i++) {
    events = await temp.store.listAuditEvents({ limit: 1000 });
    if (!events.some((e) => e.action === WORKFLOW_ACTIONS.runEnd)) await sleep(10);
  }
  const results = events.filter((e) => e.action === WORKFLOW_ACTIONS.toolResult && e.metadata.tool === "find_patient");
  assert.deepEqual(results.map((e) => e.scope?.recordIds), [["p-0001", "p-0002", "p-0003"], ["p-0001", "p-0002"], ["p-0003"]],
    "every returned candidate is a disclosed record");
  assert.deepEqual(results.map((e) => e.metadata.returnedCount), [3, 2, 1]);
  assert.match(description, /ambiguous/, "the description explains the ambiguous result");
});
