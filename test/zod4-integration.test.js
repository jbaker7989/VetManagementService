// #69 integration, across real project boundaries:
// - AC3: the pi upsert_visit tool (converted JSON Schema) → the real store: a caller's office-charge line is
//   replaced by the server-computed one, so the rule survives the conversion because it is enforced in code.
// - AC4: the HTTP API (express JSON body limit, then the zod proposal schema) refuses 100,000 cost lines: a
//   realistic payload is refused with 413 before validation; a compact one that fits is refused by .max() with 400.
//   Neither queues a proposal, and both answer within 2 s.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createApp } from "../server.js";
import { createApprovalGate } from "../lib/approvalGate.js";
import { createSessionRegistry } from "../lib/sessionRegistry.js";
import { createVetTools } from "../lib/tools.js";
import { applyOfficeCharge } from "../lib/billing.js";
import { MAX_UPLOAD_BYTES } from "../lib/intake.js";
import { createTempStore } from "./helpers/app.js";

const OVERSIZED = 100_000;
const TOKEN = "c".repeat(40);
const clients = JSON.stringify([{ id: "lab-69", sha256: createHash("sha256").update(TOKEN).digest("hex"), permissions: ["propose"] }]);
const seed = { patients: [{ id: "p-69", name: "Synthetic Biscuit", species: "dog", owner: { name: "Example Owner" } }],
  visits: [{ id: "v-69", patientId: "p-69", status: "checked-in", assignedVeterinarian: "Dr. Priya Nair" }] };

test("69 integration AC3: a caller's office-charge line is recomputed by the store after the tool schema check", async (t) => {
  const temp = await createTempStore(seed);
  t.after(() => temp.close());
  const propose = async (tool, params) => ({ approved: true, record: await temp.store.upsertVisit(params) });
  const tool = createVetTools(temp.store, propose, "chat").find((candidate) => candidate.name === "upsert_visit");
  const costs = [{ item: "Exam", amount: 100, type: "vet-fee" }, { item: "Office charge", amount: 999, type: "office-charge" }];
  const result = await tool.execute("call-69", { id: "v-69", costs });
  assert.notEqual(result.isError, true, result.content[0].text);
  const [saved] = (await temp.store.listVisits()).filter((visit) => visit.id === "v-69");
  const office = saved.costs.filter((line) => line.type === "office-charge");
  assert.equal(office.length, 1);
  assert.equal(office[0].amount, applyOfficeCharge([costs[0]]).find((line) => line.type === "office-charge").amount);
  assert.notEqual(office[0].amount, 999, "the caller's office charge is never saved");
});

async function httpFixture(t) {
  const temp = await createTempStore(seed);
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 1000 });
  let proposed = 0;
  const propose = gate.propose.bind(gate);
  gate.propose = (...args) => { proposed += 1; return propose(...args); };
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions: createSessionRegistry({ idleMs: 60_000 }),
    env: { HOST: "127.0.0.1", VET_MODE: "development", VET_API_CLIENTS: clients } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await temp.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/integrations/proposals`;
  const send = async (body) => {
    const started = performance.now();
    const response = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body });
    return { status: response.status, body: await response.json(), ms: performance.now() - started };
  };
  return { send, proposed: () => proposed };
}

test("69 integration AC4: the HTTP body limit refuses 100,000 cost lines before validation", async (t) => {
  const { send, proposed } = await httpFixture(t);
  const costs = Array.from({ length: OVERSIZED }, (_, i) => ({ item: `Line ${i}`, amount: 1, type: "other" }));
  const body = JSON.stringify({ tool: "upsert_visit", params: { id: "v-69", costs } });
  assert.ok(Buffer.byteLength(body) > MAX_UPLOAD_BYTES, "the realistic payload is larger than the 1 MB limit");
  const refused = await send(body);
  assert.equal(refused.status, 413);
  assert.notEqual(refused.body.error, "Invalid proposal tool or parameters", "refused by the body parser, not the schema");
  assert.ok(refused.ms < 2000, `answered in ${Math.round(refused.ms)} ms`);
  assert.equal(proposed(), 0);
});

test("69 integration AC4: 100,000 compact cost lines inside the body limit are refused by the schema's .max()", async (t) => {
  const { send, proposed } = await httpFixture(t);
  const body = JSON.stringify({ tool: "upsert_visit", params: { id: "v-69", costs: Array.from({ length: OVERSIZED }, () => ({})) } });
  assert.ok(Buffer.byteLength(body) < MAX_UPLOAD_BYTES, "the compact payload reaches validation");
  const refused = await send(body);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, "Invalid proposal tool or parameters");
  assert.ok(refused.ms < 2000, `answered in ${Math.round(refused.ms)} ms`);
  assert.equal(proposed(), 0);
  const accepted = await send(JSON.stringify({ tool: "upsert_visit", params: { id: "v-69", costs: [{ item: "Exam", amount: 40, type: "vet-fee" }] } }));
  assert.equal(accepted.status, 202, "a normal bill is still queued");
  assert.equal(proposed(), 1);
});
