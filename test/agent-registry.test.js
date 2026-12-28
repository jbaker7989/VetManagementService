import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, symlinkSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function fixture(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "vet-registry-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, "agents", "example"), { recursive: true });
  writeFileSync(path.join(home, "instructions.md"), "Trusted synthetic instructions");
  const definition = { id: "example", displayName: "Example", instructionFiles: ["instructions.md"],
    allowedTools: ["find_patient", "upsert_patient"], roles: ["veterinarian"], callees: [], triggers: [],
    outputSchema: "text", evalSuite: "clinical", timeoutMs: null, budget: { maxTokens: null, maxCostUsd: null } };
  const save = (value = definition) => writeFileSync(path.join(home, "agents", "example", "agent.json"), JSON.stringify(value));
  save();
  return { home, definition, save };
}

test("55 unit AC1/2: strict definition validation reports invalid fields and references", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  const f = fixture(t);
  const load = () => loadAgentRegistry({ agentHome: f.home });
  assert.deepEqual(load().ids, ["example"]);
  // #279: each failure names its closed reason and a value-free field path, never the offending value.
  for (const [patch, reason, at] of [
    [{ allowedTools: ["bash"] }, "unknown_tool", "allowedTools[0]"],
    [{ callees: ["missing"] }, "unknown_callee", "callees[0]"],
    [{ instructionFiles: ["missing.md"] }, "instruction_path", "instructionFiles[0]"],
    [{ instructionFiles: ["../outside.md"] }, "instruction_path", "instructionFiles[0]"],
    [{ timeoutMs: -1 }, "schema", "timeoutMs"], [{ roles: ["invented"] }, "schema", "roles[0]"],
    [{ outputSchema: "unknown" }, "schema", "outputSchema"], [{ budget: { maxTokens: -1, maxCostUsd: null } }, "schema", "budget.maxTokens"],
    [{ id: "different" }, "id_mismatch", "id"], [{ extra: true }, "schema", undefined],
    [{ triggers: ["visit.saved"] }, "schema", "triggers[0]"],
  ]) {
    f.save({ ...f.definition, ...patch });
    assert.throws(load, (error) => {
      assert.equal(error.reason, reason, JSON.stringify(patch));
      assert.equal(error.at, at, JSON.stringify(patch));
      assert.match(error.message, /^Agent registry: agents\/example\/agent\.json is invalid /);
      for (const value of Object.values(patch).flat()) if (typeof value === "string") assert.ok(!error.message.includes(value), error.message);
      return true;
    });
  }
  f.save();
  const definition = load().get("example");
  assert.throws(() => definition.allowedTools.push("bash"), TypeError);
  assert.throws(() => { definition.budget.maxTokens = 1; }, TypeError);
});

test("55 integration AC2/3/4: shipped registry drives audit, instructions and approval-only tool wrappers", async () => {
  const { agentRegistry, readAgentInstructions } = await import("../lib/agents/registry.js");
  const { TOOL_ALLOWLIST } = await import("../lib/agents/tools.js");
  const { METADATA_AGENTS } = await import("../lib/auditEvents.js");
  const { TOOL_NAMES, createVetTools } = await import("../lib/tools.js");
  const { canConsultRx, RX_TIMEOUT_MS } = await import("../lib/rxAgent.js");
  assert.deepEqual(METADATA_AGENTS, ["bill-draft", "clinic", "owner-reminder", "rx-recommendation", "triage", "visit-summary"]);
  assert.deepEqual(METADATA_AGENTS, agentRegistry.ids);
  assert.deepEqual(TOOL_NAMES, {
    chat: ["list_patients", "find_patient", "upsert_patient", "list_visits", "upsert_visit"],
    intake: ["upsert_patient", "upsert_visit"],
    rx: ["find_patient", "list_visits", "search_approved_drugs", "get_approved_drug"],
  });
  assert.equal(RX_TIMEOUT_MS, 180000);
  assert.equal(canConsultRx({ type: "staff", role: "veterinarian" }), true);
  assert.equal(canConsultRx({ type: "staff", role: "admin" }), false);
  assert.equal(canConsultRx({ type: "anonymous" }), true);
  assert.equal(canConsultRx({ type: "anonymous" }, { clinicId: "clinic" }), false);
  for (const id of agentRegistry.ids) {
    const def = agentRegistry.get(id);
    assert.deepEqual(def.callees, []);
    const drafts = { "bill-draft": ["visit.closed"], "visit-summary": ["visit.closed"], "owner-reminder": ["followup.scheduled"], triage: ["visit.checked_in"] };
    assert.deepEqual(def.triggers, drafts[id] ?? []);
    if (drafts[id]) assert.deepEqual(def.allowedTools, [], "MA-15: an unattended agent has no tools");
    const instructions = await readAgentInstructions(id);
    assert.deepEqual(instructions.map(file => file.content), def.instructionFiles.map(file => readFileSync(path.join(root, "agent-home", file), "utf8")));
    for (const name of def.allowedTools) {
      assert.ok(TOOL_ALLOWLIST[name]);
      if (TOOL_ALLOWLIST[name].access === "write") assert.equal(TOOL_ALLOWLIST[name].gate, "propose");
    }
  }
  for (const name of ["upsert_patient", "upsert_visit"]) {
    let proposed;
    const tools = createVetTools({}, async (...args) => { proposed = args; return { approved: false, reason: "test rejected" }; }, "chat");
    const result = await tools.find(tool => tool.name === name).execute("call", {});
    assert.equal(proposed[0], name);
    assert.match(result.content[0].text, /Nothing was saved/);
  }
  assert.ok(agentRegistry.get("rx-recommendation").allowedTools.every(name => TOOL_ALLOWLIST[name].access !== "write"));
});

test("55 e2e AC2: real server startup rejects an invalid agent definition before listening", async (t) => {
  const { agentRegistry } = await import("../lib/agents/registry.js");
  assert.ok(agentRegistry.get("clinic"));
  const directory = mkdtempSync(path.join(os.tmpdir(), "vet-registry-server-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(root, "lib"), path.join(directory, "lib"), { recursive: true });
  for (const file of ["server.js", "package.json"]) cpSync(path.join(root, file), path.join(directory, file));
  const home = path.join(directory, "agent-home");
  mkdirSync(home);
  for (const file of ["AGENTS.md", "brain", "agents"]) cpSync(path.join(root, "agent-home", file), path.join(home, file), { recursive: true });
  symlinkSync(path.join(root, "node_modules"), path.join(directory, "node_modules"));
  const config = path.join(home, "agents", "clinic", "agent.json");
  const definition = JSON.parse(readFileSync(config, "utf8"));
  definition.allowedTools.push("direct_database_write");
  writeFileSync(config, JSON.stringify(definition));
  const result = spawnSync(process.execPath, ["server.js"], { cwd: directory, encoding: "utf8", timeout: 15000,
    env: devServerEnv({ ...process.env, VET_DATA_DIR: path.join(directory, "data"), PORT: "0" }) });
  assert.notEqual(result.status, 0);
  assert.equal(result.error, undefined);
  // #279: the reviewed diagnostic names the file, the closed reason and the field, never the tool name from the file.
  assert.match(result.stderr, new RegExp(`agents/clinic/agent\\.json is invalid \\(unknown_tool at allowedTools\\[${definition.allowedTools.length - 1}\\]\\)`));
  assert.doesNotMatch(result.stderr, /direct_database_write/);
  assert.doesNotMatch(result.stdout, /listening/i);
});
