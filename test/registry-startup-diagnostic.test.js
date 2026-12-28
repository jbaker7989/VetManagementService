// #279: a malformed agent registry file stops startup with one reviewed diagnostic (file, closed reason, exit code 1),
// with no stack trace and no file contents. Every fixture is synthetic and carries a canary that must never be printed.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CANARY = "canary-279-synthetic";
const DIAGNOSTIC = /^\S+ Agent registry: [A-Za-z0-9._?/-]+ is invalid \([a-z_]+( at [A-Za-z0-9.[\]]+)?\); fix the file and restart$/;

const REASONS = ["invalid_json", "schema", "id_mismatch", "unknown_tool", "write_tool_without_propose", "tool_context",
  "instruction_path", "unknown_callee", "unexpected_entry", "unreadable", "no_definitions", "duplicate_context"];

test("#279 unit AC1: each closed reason builds the reviewed one-line diagnostic and nothing else is accepted", async () => {
  const { AGENT_REGISTRY_REASONS, AgentRegistryError, safeIssuePath } = await import("../lib/agents/registry.js");
  assert.deepEqual([...AGENT_REGISTRY_REASONS].sort(), [...REASONS].sort());
  assert.ok(Object.isFrozen(AGENT_REGISTRY_REASONS));
  for (const reason of REASONS) {
    const error = new AgentRegistryError(reason, "agents/example/agent.json");
    assert.equal(error.message, `Agent registry: agents/example/agent.json is invalid (${reason}); fix the file and restart`);
    assert.equal(error.reason, reason);
    assert.equal(error.exitCode, 1);
    assert.equal(error.cause, undefined);
  }
  assert.equal(new AgentRegistryError("schema", "agents/example/agent.json", "allowedTools[2]").message,
    "Agent registry: agents/example/agent.json is invalid (schema at allowedTools[2]); fix the file and restart");
  assert.throws(() => new AgentRegistryError(CANARY, "agents/example/agent.json"), /unknown registry reason/);
  // A path keeps schema field names and indexes only: record and unrecognised keys come from the file.
  assert.equal(safeIssuePath(["allowedTools", 2]), "allowedTools[2]");
  assert.equal(safeIssuePath(["budget", "maxTokens"]), "budget.maxTokens");
  assert.equal(safeIssuePath(["toolContexts", "rx", 0]), "toolContexts.rx[0]");
  assert.equal(safeIssuePath(["toolContexts", CANARY]), "toolContexts");
  assert.equal(safeIssuePath([CANARY]), undefined);
  assert.equal(safeIssuePath([]), undefined);
  // A directory name can't break the single line or smuggle text.
  assert.equal(new AgentRegistryError("schema", `agents/bad\nname${"x".repeat(80)}/agent.json`).message.includes("\n"), false);
});

function syntheticHome(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "vet-279-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(path.join(home, "instructions.md"), "Trusted synthetic instructions");
  const base = (id) => ({ id, displayName: "Example", instructionFiles: ["instructions.md"], allowedTools: ["find_patient", "upsert_patient"],
    roles: ["veterinarian"], callees: [], triggers: [], outputSchema: "text", evalSuite: "clinical", timeoutMs: null,
    budget: { maxTokens: null, maxCostUsd: null } });
  const write = (id, value) => {
    mkdirSync(path.join(home, "agents", id), { recursive: true });
    writeFileSync(path.join(home, "agents", id, "agent.json"), typeof value === "string" ? value : JSON.stringify(value));
  };
  mkdirSync(path.join(home, "agents"));
  return { home, base, write };
}

test("#279 integration AC1: loadAgentRegistry returns the reviewed error for one malformed file per reason", async (t) => {
  const { loadAgentRegistry, AgentRegistryError } = await import("../lib/agents/registry.js");
  const cases = [
    ["invalid_json", "example/agent.json", undefined, (f) => f.write("example", `{"id": "example", "displayName": ${CANARY}}`)],
    ["invalid_json", "example/agent.json", undefined, (f) => f.write("example", "")],
    ["schema", "example/agent.json", "displayName", (f) => f.write("example", { ...f.base("example"), displayName: 7 })],
    ["schema", "example/agent.json", "roles[0]", (f) => f.write("example", { ...f.base("example"), roles: [CANARY] })],
    ["schema", "example/agent.json", undefined, (f) => f.write("example", { ...f.base("example"), [CANARY]: true })],
    ["schema", "example/agent.json", "toolContexts", (f) => f.write("example", { ...f.base("example"), toolContexts: { [CANARY]: [] } })],
    ["id_mismatch", "example/agent.json", "id", (f) => f.write("example", f.base("other"))],
    ["unknown_tool", "example/agent.json", "allowedTools[1]", (f) => f.write("example", { ...f.base("example"), allowedTools: ["find_patient", CANARY] })],
    // The shipped allowlist has no write tool without the propose gate, so this case passes a synthetic allowlist
    // through the loader's fixture seam.
    ["write_tool_without_propose", "example/agent.json", "allowedTools[0]", (f) => f.write("example", { ...f.base("example"), allowedTools: ["synthetic_write"] }),
      { toolAllowlist: { synthetic_write: { access: "write", gate: "direct" } } }],
    ["tool_context", "example/agent.json", "toolContexts.chat[0]", (f) => f.write("example", { ...f.base("example"), allowedTools: ["find_patient"], toolContexts: { chat: ["upsert_patient"] } })],
    ["instruction_path", "example/agent.json", "instructionFiles[0]", (f) => f.write("example", { ...f.base("example"), instructionFiles: [`../${CANARY}.md`] })],
    ["unknown_callee", "example/agent.json", "callees[0]", (f) => f.write("example", { ...f.base("example"), callees: [CANARY] })],
    ["unexpected_entry", "stray.txt", undefined, (f) => writeFileSync(path.join(f.home, "agents", "stray.txt"), CANARY)],
    ["unreadable", "example/agent.json", undefined, (f) => mkdirSync(path.join(f.home, "agents", "example"))],
    ["no_definitions", "agents", undefined, () => {}],
    ["duplicate_context", "second/agent.json", "toolContexts.chat", (f) => {
      f.write("first", { ...f.base("first"), toolContexts: { chat: ["find_patient"] } });
      f.write("second", { ...f.base("second"), toolContexts: { chat: ["find_patient"] } });
    }],
  ];
  const seen = new Set();
  for (const [reason, file, at, arrange, options = {}] of cases) {
    const f = syntheticHome(t);
    arrange(f);
    let thrown;
    try { loadAgentRegistry({ agentHome: f.home, ...options }); } catch (error) { thrown = error; }
    assert.ok(thrown instanceof AgentRegistryError, `${reason}: ${thrown}`);
    assert.equal(thrown.reason, reason);
    const expectedFile = file === "agents" ? "agents" : `agents/${file}`;
    assert.equal(thrown.file, expectedFile, reason);
    assert.equal(thrown.at, at, reason);
    assert.equal(thrown.message, `Agent registry: ${expectedFile} is invalid (${reason}${at ? ` at ${at}` : ""}); fix the file and restart`);
    assert.equal(thrown.cause, undefined, reason);
    assert.doesNotMatch(thrown.stack, /canary/i, reason);
    seen.add(reason);
  }
  assert.deepEqual([...seen].sort(), [...REASONS].sort());
});

function copiedTree(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "vet-279-tree-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(root, "lib"), path.join(directory, "lib"), { recursive: true });
  for (const file of ["server.js", "package.json"]) cpSync(path.join(root, file), path.join(directory, file));
  const home = path.join(directory, "agent-home");
  mkdirSync(home);
  for (const file of ["AGENTS.md", "brain", "agents", "mcp", "rx", "settings.json", "fee-schedule.json", "veterinarians.json"]) {
    cpSync(path.join(root, "agent-home", file), path.join(home, file), { recursive: true });
  }
  symlinkSync(path.join(root, "node_modules"), path.join(directory, "node_modules"));
  const config = path.join(home, "agents", "clinic", "agent.json");
  return { directory, config, definition: JSON.parse(readFileSync(config, "utf8")) };
}

function assertOneDiagnostic(result, expected) {
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  const lines = result.stderr.split("\n").filter(Boolean);
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0], DIAGNOSTIC);
  assert.ok(lines[0].endsWith(expected), lines[0]);
  assert.doesNotMatch(result.stderr, /^\s+at /m);
  assert.doesNotMatch(result.stderr + result.stdout, /canary|cause|Node\.js v/i);
}

const MALFORMED = [
  ["invalid_json", (tree) => `{"id": "clinic", "displayName": ${CANARY}}`,
    "Agent registry: agents/clinic/agent.json is invalid (invalid_json); fix the file and restart"],
  ["unknown_tool", (tree) => JSON.stringify({ ...tree.definition, allowedTools: [...tree.definition.allowedTools, CANARY] }),
    (tree) => `Agent registry: agents/clinic/agent.json is invalid (unknown_tool at allowedTools[${tree.definition.allowedTools.length}]); fix the file and restart`],
];

test("#279 e2e AC1/AC2: node server.js with a malformed synthetic registry exits 1 with one diagnostic line", async (t) => {
  for (const [name, content, expected] of MALFORMED) {
    const tree = copiedTree(t);
    writeFileSync(tree.config, content(tree));
    const result = spawnSync(process.execPath, ["server.js"], { cwd: tree.directory, encoding: "utf8", timeout: 15000,
      env: devServerEnv({ PATH: process.env.PATH, VET_DATA_DIR: path.join(tree.directory, "data"), PORT: "0", VET_EVAL_API_KEY: "" }) });
    assertOneDiagnostic(result, typeof expected === "function" ? expected(tree) : expected);
    assert.doesNotMatch(result.stdout, /listening/i, name);
  }
});

test("#279 e2e AC1: the MCP server refuses a malformed synthetic registry with the same diagnostic", async (t) => {
  const tree = copiedTree(t);
  writeFileSync(tree.config, MALFORMED[0][1](tree));
  const result = spawnSync(process.execPath, ["agent-home/mcp/server.js"], { cwd: tree.directory, encoding: "utf8", timeout: 15000, input: "",
    env: { PATH: process.env.PATH, VET_DATA_DIR: path.join(tree.directory, "data"), VET_EVAL_API_KEY: "" } });
  assertOneDiagnostic(result, MALFORMED[0][2]);
  assert.equal(result.stdout, "");
});
