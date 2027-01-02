// #279: a malformed agent registry file stops startup with one reviewed diagnostic (file, closed reason, exit code 1),
// with no stack trace and no file contents. Every fixture is synthetic and carries a canary that must never be printed.
import test from "node:test";
import assert from "node:assert/strict";
import fs, { cpSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { devServerEnv } from "./helpers/serverEnv.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CANARY = "canary-279-synthetic";
const DIAGNOSTIC = /^\S+ Agent registry: [A-Za-z0-9._?/-]+ is invalid \([a-z_]+( at [A-Za-z0-9.[\]]+)?\); fix the file and restart$/;

const REASONS = ["invalid_json", "schema", "id_mismatch", "unknown_tool", "write_tool_without_propose", "tool_context",
  "instruction_path", "unknown_callee", "unexpected_entry", "unreadable", "outside_home", "no_definitions", "duplicate_context"];
const OUTSIDE_ERROR = {
  name: "AgentRegistryError", reason: "outside_home", file: "agents/example/agent.json", exitCode: 1,
  message: "Agent registry: agents/example/agent.json is invalid (outside_home); fix the file and restart",
};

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
  const directory = mkdtempSync(path.join(os.tmpdir(), "vet-registry-home-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return syntheticDefinitions(path.join(directory, "agent-home"));
}

function syntheticDefinitions(home) {
  mkdirSync(path.join(home, "agents"), { recursive: true });
  writeFileSync(path.join(home, "instructions.md"), "Trusted synthetic instructions");
  const base = (id) => ({ id, displayName: "Example", instructionFiles: ["instructions.md"], allowedTools: ["find_patient", "upsert_patient"],
    roles: ["veterinarian"], callees: [], triggers: [], outputSchema: "text", evalSuite: "clinical", timeoutMs: null,
    budget: { maxTokens: null, maxCostUsd: null } });
  const write = (id, value) => {
    mkdirSync(path.join(home, "agents", id), { recursive: true });
    writeFileSync(path.join(home, "agents", id, "agent.json"), typeof value === "string" ? value : JSON.stringify(value));
  };
  return { home, base, write };
}

function linkOutside(home, shape, content) {
  const agents = path.join(home, "agents");
  const agent = path.join(agents, "example");
  const outside = path.join(path.dirname(home), "agent-home-sibling");
  const targetDir = path.join(outside, "example");
  mkdirSync(targetDir, { recursive: true });
  const target = path.join(targetDir, "agent.json");
  writeFileSync(target, content);
  if (shape === "linked agents parent") {
    rmdirSync(agents);
    symlinkSync(outside, agents, "dir");
  } else if (shape === "linked agent directory") {
    symlinkSync(targetDir, agent, "dir");
  } else {
    mkdirSync(agent);
    symlinkSync(target, path.join(agent, "agent.json"), "file");
  }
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
    ["outside_home", "example/agent.json", undefined, (f) => linkOutside(f.home, "linked definition file", CANARY)],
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

test("#306 unit AC1/AC2: escaping file and directory resolutions are refused before definition I/O", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  const home = path.resolve("synthetic-agent-home");
  const agent = path.join(home, "agents", "example");
  const outside = path.join(`${home}-sibling`, "example");
  for (const shape of ["linked definition file", "linked agent directory"]) {
    await t.test(shape, (t) => {
      const directoryLink = shape === "linked agent directory";
      t.mock.method(fs, "readdirSync", () => [{
        name: "example", isDirectory: () => !directoryLink, isSymbolicLink: () => directoryLink,
      }]);
      t.mock.method(fs, "statSync", () => ({ isDirectory: () => true }));
      t.mock.method(fs, "realpathSync", (candidate) => {
        if (candidate === agent && directoryLink) return outside;
        if (candidate === path.join(agent, "agent.json")) return path.join(outside, "agent.json");
        return candidate;
      });
      const open = t.mock.method(fs, "openSync", () => assert.fail("definition opened"));
      const read = t.mock.method(fs, "readFileSync", () => CANARY);
      syncBuiltinESMExports();
      try {
        assert.throws(() => loadAgentRegistry({ agentHome: home }), OUTSIDE_ERROR);
        assert.equal(open.mock.callCount(), 0);
        assert.equal(read.mock.callCount(), 0);
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    });
  }
});

test("#306 unit AC1: a Linux descriptor outside the home is closed before reading", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  const home = path.resolve("synthetic-agent-home");
  const descriptor = 42;
  t.mock.property(process, "platform", "linux");
  t.mock.method(fs, "readdirSync", () => [{ name: "example", isDirectory: () => true, isSymbolicLink: () => false }]);
  t.mock.method(fs, "existsSync", (candidate) => candidate === "/proc/self/fd");
  t.mock.method(fs, "realpathSync", (candidate) => candidate);
  t.mock.method(fs, "openSync", () => descriptor);
  t.mock.method(fs, "fstatSync", () => ({ isFile: () => true }));
  t.mock.method(fs, "readlinkSync", (candidate) => {
    assert.equal(candidate, `/proc/self/fd/${descriptor}`);
    return path.join(`${home}-sibling`, "agent.json");
  });
  const close = t.mock.method(fs, "closeSync", () => {});
  const read = t.mock.method(fs, "readFileSync", () => CANARY);
  syncBuiltinESMExports();
  try {
    assert.throws(() => loadAgentRegistry({ agentHome: home }), OUTSIDE_ERROR);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(close.mock.callCount(), 1);
    assert.deepEqual(close.mock.calls[0].arguments, [descriptor]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("#306 integration AC1/AC2: real definition and directory links outside the home are refused", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  for (const shape of ["linked definition file", "linked agent directory", "linked agents parent"]) {
    await t.test(shape, (t) => {
      const f = syntheticHome(t);
      linkOutside(f.home, shape, JSON.stringify(f.base("example")));
      assert.throws(() => loadAgentRegistry({ agentHome: f.home }), OUTSIDE_ERROR);
    });
  }
});

test("#306 integration AC1: relative links within a linked home remain usable", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  const f = syntheticHome(t);
  const alias = path.join(path.dirname(f.home), "agent-home-alias");
  const storage = path.join(f.home, "stored");
  mkdirSync(path.join(storage, "example"), { recursive: true });
  writeFileSync(path.join(storage, "definition.json"), JSON.stringify(f.base("example")));
  symlinkSync("../definition.json", path.join(storage, "example", "agent.json"), "file");
  symlinkSync("../stored/example", path.join(f.home, "agents", "example"), "dir");
  symlinkSync("agent-home", alias, "dir");
  assert.deepEqual(loadAgentRegistry({ agentHome: alias }).get("example"), f.base("example"));
});

test("#306 integration AC1: dangling links and link cycles use unreadable", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  for (const [label, target, link, type] of [
    ["dangling file", "missing.json", "example/agent.json", "file"],
    ["dangling directory", "missing", "example", "dir"],
    ["file cycle", "agent.json", "example/agent.json", "file"],
  ]) {
    await t.test(label, (t) => {
      const f = syntheticHome(t);
      const location = path.join(f.home, "agents", link);
      mkdirSync(path.dirname(location), { recursive: true });
      symlinkSync(target, location, type);
      assert.throws(() => loadAgentRegistry({ agentHome: f.home }), {
        name: "AgentRegistryError", reason: "unreadable", file: "agents/example/agent.json",
      });
    });
  }
});

function copyServer(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "vet-279-tree-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(root, "lib"), path.join(directory, "lib"), { recursive: true });
  for (const file of ["server.js", "package.json"]) cpSync(path.join(root, file), path.join(directory, file));
  const home = path.join(directory, "agent-home");
  mkdirSync(home);
  symlinkSync(path.join(root, "node_modules"), path.join(directory, "node_modules"));
  return { directory, home };
}

function copiedTree(t) {
  const { directory, home } = copyServer(t);
  for (const file of ["AGENTS.md", "brain", "agents", "mcp", "rx", "settings.json", "fee-schedule.json", "veterinarians.json"]) {
    cpSync(path.join(root, "agent-home", file), path.join(home, file), { recursive: true });
  }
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

test("#306 e2e AC1/AC2: server startup prints one confined diagnostic for either link shape", async (t) => {
  for (const shape of ["linked definition file", "linked agent directory"]) {
    await t.test(shape, (t) => {
      const { directory, home } = copyServer(t);
      mkdirSync(path.join(home, "agents"));
      linkOutside(home, shape, CANARY);
      const result = spawnSync(process.execPath, ["server.js"], { cwd: directory, encoding: "utf8", timeout: 15000,
        env: devServerEnv({ PATH: process.env.PATH, VET_DATA_DIR: path.join(directory, "data"), PORT: "0", VET_EVAL_API_KEY: "" }) });
      assertOneDiagnostic(result, OUTSIDE_ERROR.message);
      assert.equal(result.stdout, "");
    });
  }
});

const MALFORMED_FAILURES = [
  { file: "agents/alpha/agent.json", reason: "invalid_json", at: undefined },
  { file: "agents/beta/agent.json", reason: "unknown_tool", at: "allowedTools[0]" },
];
const MALFORMED_LINES = [
  "Agent registry: agents/alpha/agent.json is invalid (invalid_json); fix the file and restart",
  "Agent registry: agents/beta/agent.json is invalid (unknown_tool at allowedTools[0]); fix the file and restart",
];

function writeTwoMalformedDefinitions(f) {
  f.write("beta", { ...f.base("beta"), allowedTools: [CANARY], instructionFiles: [`${CANARY}.md`] });
  f.write("alpha", `{"displayName": ${CANARY}}`);
}

test("#307 unit AC1/AC2: collect invalid entries in sorted order and bound the diagnostic", async (t) => {
  const { loadAgentRegistry, AgentRegistryError } = await import("../lib/agents/registry.js");
  const home = path.resolve("synthetic-agent-home");
  const stray = (index) => ({
    name: `a${String(index).padStart(2, "0")}.txt`,
    isDirectory: () => false,
    isSymbolicLink: () => false,
  });
  for (const count of [2, 20, 50]) {
    await t.test(`${count} invalid entries`, (t) => {
      t.mock.method(fs, "realpathSync", () => home);
      const entries = Array.from({ length: count }, (_, index) => stray(count - index));
      t.mock.method(fs, "readdirSync", () => entries);
      syncBuiltinESMExports();
      try {
        assert.throws(() => loadAgentRegistry({ agentHome: home }), (error) => {
          assert.ok(error instanceof AgentRegistryError);
          const retained = Math.min(count, 20);
          const names = Array.from({ length: retained }, (_, index) => `agents/${stray(index + 1).name}`);
          assert.deepEqual(error.failures, names.map(file => ({ file, reason: "unexpected_entry", at: undefined })));
          assert.equal(error.omitted, count - retained);
          const lines = names.map(file => `Agent registry: ${file} is invalid (unexpected_entry); fix the file and restart`);
          if (count > retained) lines.push("Agent registry: and 30 more");
          assert.equal(error.message, lines.join("\n"));
          return true;
        });
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    });
  }
});

test("#307 unit AC1: a directory-level refusal stops before reading definition files", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  for (const reason of ["unreadable", "no_definitions"]) {
    await t.test(reason, (t) => {
      const home = path.resolve("synthetic-agent-home");
      t.mock.method(fs, "realpathSync", () => home);
      t.mock.method(fs, "readdirSync", () => {
        if (reason === "unreadable") throw new Error(CANARY);
        return [];
      });
      const open = t.mock.method(fs, "openSync", () => assert.fail("definition opened"));
      syncBuiltinESMExports();
      try {
        assert.throws(() => loadAgentRegistry({ agentHome: home }), {
          name: "AgentRegistryError", reason, file: "agents", exitCode: 1,
          message: `Agent registry: agents is invalid (${reason}); fix the file and restart`,
        });
        assert.equal(open.mock.callCount(), 0);
      } finally {
        t.mock.restoreAll();
        syncBuiltinESMExports();
      }
    });
  }
});

test("#307 unit AC1: one failure keeps the original value-free diagnostic", async (t) => {
  const { AgentRegistryError } = await import("../lib/agents/registry.js");
  const error = new AgentRegistryError("unreadable", `agents/alpha\n${"a".repeat(128)}/agent.json`);
  assert.equal(error.file, `agents/alpha?${"a".repeat(115)}`);
  assert.equal(error.message, `Agent registry: ${error.file} is invalid (unreadable); fix the file and restart`);
  assert.equal(error.exitCode, 1);
  assert.equal(error.cause, undefined);
});

test("#307 integration AC1/AC2: loadAgentRegistry lists both malformed files with no definition values", async (t) => {
  const { loadAgentRegistry, AgentRegistryError } = await import("../lib/agents/registry.js");
  const f = syntheticHome(t);
  writeTwoMalformedDefinitions(f);
  assert.throws(() => loadAgentRegistry({ agentHome: f.home }), (error) => {
    assert.ok(error instanceof AgentRegistryError);
    assert.deepEqual(error.failures, MALFORMED_FAILURES);
    assert.equal(error.message, MALFORMED_LINES.join("\n"));
    assert.equal(error.exitCode, 1);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.stack, /canary/i);
    return true;
  });
});

test("#307 integration AC1: cross-file checks run once every file is locally valid", async (t) => {
  const { loadAgentRegistry } = await import("../lib/agents/registry.js");
  const f = syntheticHome(t);
  const alpha = { ...f.base("alpha"), toolContexts: { chat: [] } };
  const beta = { ...f.base("beta"), toolContexts: { chat: [] }, callees: [CANARY] };
  f.write("alpha", alpha);
  f.write("beta", beta);
  f.write("gamma", { ...f.base("gamma"), callees: [CANARY] });
  f.write("delta", CANARY);
  const load = () => loadAgentRegistry({ agentHome: f.home });
  assert.throws(load, {
    reason: "invalid_json", message: "Agent registry: agents/delta/agent.json is invalid (invalid_json); fix the file and restart",
  });
  f.write("delta", f.base("delta"));
  assert.throws(load, (error) => {
    assert.deepEqual(error.failures, [
      { file: "agents/beta/agent.json", reason: "duplicate_context", at: "toolContexts.chat" },
      { file: "agents/gamma/agent.json", reason: "unknown_callee", at: "callees[0]" },
    ]);
    assert.doesNotMatch(error.message, /canary/i);
    return true;
  });
});

test("#307 e2e AC1/AC2: both entry points exit 1 and print exactly two value-free lines", async (t) => {
  const { directory, home } = copyServer(t);
  cpSync(path.join(root, "agent-home", "mcp"), path.join(home, "mcp"), { recursive: true });
  writeTwoMalformedDefinitions(syntheticDefinitions(home));
  for (const entry of ["server.js", "agent-home/mcp/server.js"]) {
    await t.test(entry, () => {
      const result = spawnSync(process.execPath, [entry], {
        cwd: directory, encoding: "utf8", input: "", timeout: 15000,
        env: devServerEnv({ PATH: process.env.PATH, DOTENV_CONFIG_PATH: "/dev/null", PORT: "0",
          VET_DATA_DIR: path.join(directory, "data") }),
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      const lines = result.stderr.trimEnd().split("\n");
      assert.equal(lines.length, 2, result.stderr);
      for (const line of lines) assert.match(line, DIAGNOSTIC);
      assert.deepEqual(lines.map(line => line.replace(/^\S+ /, "")), MALFORMED_LINES);
      assert.doesNotMatch(result.stderr, /canary|cause|Node\.js v|^\s+at /im);
    });
  }
});
