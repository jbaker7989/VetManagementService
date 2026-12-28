// #69 unit: zod 4 acceptance tests that were never written.
// - AC3: the JSON Schemas the pi agent sees for upsert_patient and upsert_visit (lib/tools.js fromShape, the MCP SDK's
//   toJsonSchemaCompat) match test/fixtures/tool-schemas/*.json; a difference fails with a diff and the update line.
// - AC3: the office-charge and cents rules, which the conversion cannot express, are enforced in code after it.
// - AC4: every zod-validated untrusted collection rejects 100,000 items by its .max() limit, in under 2 s, with heap
//   growth under 256 MB (measured in a --expose-gc child so `npm test` needs no extra flag).
// - AC1: package.json pins zod ^4.6.7 and the installed copy is at or above the GHSA-mrhx-c7xc-m3w5 fix (4.6.6).
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { createVetTools } from "../lib/tools.js";
import { mergeLocalProposalFields } from "../lib/localProposalFields.js";
import { patientFields, visitFields } from "../lib/schema.js";
import { canonicalSchema, lineDiff, matchToolSchemaSnapshot, UPDATE_INSTRUCTION } from "./helpers/toolSchemaSnapshot.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROBE = path.join(ROOT, "test/helpers/oversized-probe.js");
const run = promisify(execFile);
const LIMITS = { timeMs: 2000, heapBytes: 256 * 1024 * 1024 };

const piTools = (propose = async () => ({ approved: false, reason: "not approved" })) =>
  Object.fromEntries(createVetTools({}, propose, "chat").map((tool) => [tool.name, tool]));
const text = (result) => result.content.map((c) => c.text).join("\n");

test("69 unit AC3: the pi agent's upsert_patient and upsert_visit JSON Schemas match their snapshots", () => {
  const tools = piTools();
  matchToolSchemaSnapshot("pi-upsert_patient", tools.upsert_patient.parameters);
  matchToolSchemaSnapshot("pi-upsert_visit", tools.upsert_visit.parameters);
});

test("69 unit AC3: a schema difference fails with a line diff and the one-line update instruction", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vet-69-snap-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = { type: "object", properties: { amount: { type: "number" } } };
  matchToolSchemaSnapshot("example", before, { dir, update: true });
  assert.equal(await readFile(path.join(dir, "example.json"), "utf8"), canonicalSchema(before));
  matchToolSchemaSnapshot("example", before, { dir, update: false });
  const after = { type: "object", properties: { amount: { type: "number", multipleOf: 0.01 } } };
  assert.throws(() => matchToolSchemaSnapshot("example", after, { dir, update: false }), (error) => {
    assert.match(error.message, /example\.json differs/);
    assert.match(error.message, /^\+ +"multipleOf": 0\.01,?$/m);
    assert.ok(error.message.endsWith(UPDATE_INSTRUCTION), "ends with the update instruction");
    assert.match(UPDATE_INSTRUCTION, /UPDATE_TOOL_SCHEMAS=1/);
    return true;
  });
  assert.throws(() => matchToolSchemaSnapshot("absent", before, { dir, update: false }), /is missing\. .*UPDATE_TOOL_SCHEMAS=1/);
  assert.equal(lineDiff("a\nb\nc", "a\nc\nd"), "- b\n+ d");
});

test("69 unit AC3: the converted schema keeps the limits and the office-charge instruction, not the refinements", () => {
  const visit = toJsonSchemaCompat(z.object(visitFields));
  const costs = visit.properties.costs;
  assert.equal(costs.maxItems, 51, "50 caller lines plus the server's office-charge line");
  assert.match(costs.items.properties.type.description, /Do NOT add an 'office-charge' line yourself; the server computes it/);
  assert.ok(costs.items.properties.type.enum.includes("office-charge"), "a saved bill can be resent unchanged");
  // The whole-cents refine and the per-line and per-bill superRefine rules have no JSON Schema form.
  assert.deepEqual(costs.items.properties.amount, { type: "number" });
  assert.equal(visit.properties.medications.maxItems, 50);
  assert.equal(visit.properties.treatmentLog.maxItems, 50);
});

test("69 unit AC3: local bill validation enforces cents and charge rules and Pi refuses all submitted bills", async () => {
  const proposals = [];
  const tools = piTools(async (tool, params) => { proposals.push({ tool, params }); return { approved: false, reason: "not approved" }; });
  const refused = [
    [{ item: "Exam", amount: 12.345, type: "vet-fee" }, /must be in whole cents/],
    [{ item: "Exam", amount: -5, type: "vet-fee" }, /must be nonnegative/],
    [{ item: "Goodwill", amount: -5, type: "discount" }, /needs a reason of 3 to 200 characters/],
    [Array.from({ length: 51 }, (_, i) => ({ item: `L${i}`, amount: 1, type: "other" })), /at most 50 cost lines/],
  ];
  for (const [costs, message] of refused) {
    const lines = Array.isArray(costs) ? costs : [costs];
    assert.throws(() => mergeLocalProposalFields("upsert_visit", { patientId: "p-1" }, { costs: lines }), message);
    const result = await tools.upsert_visit.execute("call-69", { patientId: "p-1", costs: lines });
    assert.match(text(result), /local proposal card/);
  }
  assert.deepEqual(proposals, [], "no refused bill reaches staff review");
});

test("69 unit AC4: every array in the agent and MCP tool schemas has a maxItems limit", () => {
  const unbounded = [];
  const walk = (schema, at) => {
    if (!schema || typeof schema !== "object") return;
    if (schema.type === "array" && !Number.isInteger(schema.maxItems)) unbounded.push(at);
    for (const [key, value] of Object.entries(schema)) walk(value, `${at}.${key}`);
  };
  walk(toJsonSchemaCompat(z.object(patientFields)), "patient");
  walk(toJsonSchemaCompat(z.object(visitFields)), "visit");
  assert.deepEqual(unbounded, []);
});

const CASES = {
  "visit.costs": { code: "too_big", maximum: 51 },
  "visit.medications": { code: "too_big", maximum: 50 },
  "visit.treatmentLog": { code: "too_big", maximum: 50 },
  "medication.extraLabelDeparture": { code: "too_big", maximum: 4 },
  "integration.upsert_visit.costs": { code: "too_big", maximum: 51 },
  "pi.upsert_visit.treatmentLog": { code: "pi_validation", message: /treatmentLog: expected at most 50 items/ },
  "upload.rows": { code: "upload_limit", message: /^Uploads are limited to 500 rows$/ },
};
for (const [name, expected] of Object.entries(CASES)) {
  test(`69 unit AC4: 100,000 items in ${name} are rejected by the limit, in under 2 s and 256 MB of heap`, async () => {
    const { stdout } = await run(process.execPath, ["--expose-gc", PROBE, name], { cwd: ROOT, timeout: 30_000, maxBuffer: 1024 * 1024 });
    const outcome = JSON.parse(stdout);
    assert.equal(outcome.gc, true, "the probe ran with --expose-gc");
    assert.equal(outcome.rejected, true);
    assert.equal(outcome.issueCount, 1, "one issue for the limit, not one per item");
    const [issue] = outcome.issues;
    assert.equal(issue.code, expected.code);
    if (expected.maximum) assert.equal(issue.maximum, expected.maximum);
    if (expected.message) assert.match(issue.message, expected.message);
    assert.ok(outcome.ms < LIMITS.timeMs, `validated in ${Math.round(outcome.ms)} ms`);
    assert.ok(outcome.heapGrowthBytes < LIMITS.heapBytes, `heap grew ${Math.round(outcome.heapGrowthBytes / 1e6)} MB`);
  });
}

test("69 unit AC1: zod is ^4.6.7 in package.json and the installed version has the GHSA-mrhx-c7xc-m3w5 fix", async () => {
  const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies.zod, "^4.6.7");
  const installed = JSON.parse(await readFile(path.join(ROOT, "node_modules/zod/package.json"), "utf8")).version;
  const [major, minor, patch] = installed.split(/[-+]/)[0].split(".").map(Number);
  assert.ok(major === 4 && (minor > 6 || (minor === 6 && patch >= 6)), `installed zod ${installed}`);
});
