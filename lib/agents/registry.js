import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  statSync, promises as fs } from "node:fs";
import { z } from "zod";
import { TOOL_ALLOWLIST } from "./tools.js";
import { TRIGGER_EVENTS } from "./events.js";
import { logError } from "../log.js";

export const AGENT_HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../agent-home");
// References are code-owned; JSON can never load arbitrary modules or schemas.
// rx-recommendation refers to recommendationSchema in lib/rx/recommendation.js.
export const OUTPUT_SCHEMA_REFS = Object.freeze(["text", "rx-recommendation", "bill-draft", "visit-summary", "owner-reminder", "triage"]);
const token = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const toolNames = z.array(z.string().min(1)).refine(names => new Set(names).size === names.length, "duplicate tools");
export const agentDefinitionSchema = z.object({
  id: token,
  displayName: z.string().trim().min(1).max(100),
  instructionFiles: z.array(z.string().min(1)).min(1),
  allowedTools: toolNames,
  toolContexts: z.partialRecord(z.enum(["chat", "intake", "rx"]), toolNames).optional(),
  roles: z.array(z.enum(["admin", "veterinarian", "staff"])).min(1),
  callees: z.array(token),
  triggers: z.array(z.enum(TRIGGER_EVENTS)), // MA-15: record events that queue a job (lib/agents/events.js)
  outputSchema: z.enum(OUTPUT_SCHEMA_REFS),
  // "specialist" (#163): per-agent evidence from lib/eval/specialistReport.js gates the clinic switch, admission and models.
  // "none": no suite yet, so keep the agent off for real clinics.
  evalSuite: z.enum(["clinical", "rx", "specialist", "none"]),
  timeoutMs: z.number().int().positive().max(2147483647).nullable(),
  budget: z.object({ maxToolCalls: z.number().int().positive().nullable().optional(), maxTokens: z.number().int().positive().nullable(), maxCostUsd: z.number().positive().nullable() }).strict(),
}).strict();

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function inside(home, target) {
  const prefix = home.endsWith(path.sep) ? home : `${home}${path.sep}`;
  return target !== home && target.startsWith(prefix);
}

function instructionPath(home, file) {
  const fail = () => { throw new Error(`instruction file ${file} is missing or outside agent-home`); };
  if (path.isAbsolute(file) || path.extname(file) !== ".md") fail();
  const candidate = path.resolve(home, file);
  if (!inside(home, candidate)) fail();
  let descriptor;
  try {
    if (!inside(home, realpathSync(candidate))) fail();
    // Validate access without loading another agent's prompt into this session.
    // Only readAgentInstructions loads the selected agent's instruction bytes.
    descriptor = openSync(candidate, "r");
    if (!fstatSync(descriptor).isFile()) fail();
  } catch { fail(); }
  finally { if (descriptor !== undefined) closeSync(descriptor); }
  return candidate;
}

// #279: each malformed definition gets one reviewed line: the file, a closed reason and, where it helps, a
// value-free field path. Parser, schema and file-system messages can quote the file, so they are dropped, never chained.
export const AGENT_REGISTRY_REASONS = Object.freeze(["invalid_json", "schema", "id_mismatch", "unknown_tool",
  "write_tool_without_propose", "tool_context", "instruction_path", "unknown_callee", "unexpected_entry", "unreadable",
  "outside_home", "no_definitions", "duplicate_context"]);
export const AGENT_REGISTRY_EXIT_CODE = 1; // the refused-startup convention of lib/startupGuard.js

export class AgentRegistryError extends Error {
  constructor(reason, file, at) {
    if (!AGENT_REGISTRY_REASONS.includes(reason)) throw new TypeError("unknown registry reason");
    // Directory names are the operator's: keep the diagnostic on one line and free of anything else.
    const shown = String(file).replace(/[^A-Za-z0-9._/-]/g, "?").slice(0, 128);
    super(`Agent registry: ${shown} is invalid (${reason}${at ? ` at ${at}` : ""}); fix the file and restart`);
    this.name = "AgentRegistryError";
    Object.assign(this, { reason, file: shown, at, exitCode: AGENT_REGISTRY_EXIT_CODE });
  }
}

const MAX_REPORTED_FAILURES = 20;

class AggregateAgentRegistryError extends AgentRegistryError {
  constructor(errors, omitted) {
    const [first] = errors;
    super(first.reason, first.file, first.at);
    this.name = "AggregateAgentRegistryError";
    this.failures = errors.map(({ file, reason, at }) => ({ file, reason, at }));
    this.omitted = omitted;
    const lines = errors.map(error => error.message);
    if (omitted) lines.push(`Agent registry: and ${omitted} more`);
    this.message = lines.join("\n");
  }
}

// Field names the schema defines. Record keys and unrecognised keys come from the file, so a path stops before them.
const SCHEMA_FIELDS = new Set([...Object.keys(agentDefinitionSchema.shape),
  ...Object.keys(agentDefinitionSchema.shape.budget.shape), "chat", "intake", "rx"]);
export function safeIssuePath(segments = []) {
  let out = "";
  for (const segment of segments) {
    if (Number.isInteger(segment) && segment >= 0) out += `[${segment}]`;
    else if (typeof segment === "string" && SCHEMA_FIELDS.has(segment)) out += out ? `.${segment}` : segment;
    else break;
  }
  return out && !out.startsWith("[") ? out : undefined;
}

function loadDefinition(home, agentsDir, entry, toolAllowlist) {
  const { name } = entry;
  const file = `agents/${name}/agent.json`;
  const fail = (reason, at) => { throw new AgentRegistryError(reason, file, at); };
  let text, raw;
  try {
    const directory = realpathSync(path.join(agentsDir, name));
    if (entry.isSymbolicLink() && !statSync(directory).isDirectory()) {
      throw new AgentRegistryError("unexpected_entry", `agents/${name}`);
    }
    if (!inside(home, directory)) fail("outside_home");
    const definitionPath = realpathSync(path.join(directory, "agent.json"));
    if (!inside(home, definitionPath)) fail("outside_home");
    const descriptor = openSync(definitionPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!fstatSync(descriptor).isFile()) fail("unreadable");
      // Check the opened file on Linux with procfs. Elsewhere the canonical path and no-follow open guard the final
      // component, while concurrent changes to its parent directories still require host write access.
      if (process.platform === "linux" && existsSync("/proc/self/fd") &&
          !inside(home, readlinkSync(`/proc/self/fd/${descriptor}`))) fail("outside_home");
      text = readFileSync(descriptor, "utf8");
    } finally { closeSync(descriptor); }
  } catch (error) {
    if (error instanceof AgentRegistryError) throw error;
    fail("unreadable");
  }
  try { raw = JSON.parse(text); } catch { fail("invalid_json"); }
  const parsed = agentDefinitionSchema.safeParse(raw);
  if (!parsed.success) fail("schema", safeIssuePath(parsed.error.issues[0]?.path));
  const definition = parsed.data;
  if (definition.id !== name) fail("id_mismatch", "id");
  definition.allowedTools.forEach((tool, index) => {
    if (!Object.hasOwn(toolAllowlist, tool)) fail("unknown_tool", `allowedTools[${index}]`);
    const capability = toolAllowlist[tool];
    if (capability.access === "write" && capability.gate !== "propose") fail("write_tool_without_propose", `allowedTools[${index}]`);
  });
  for (const [context, names] of Object.entries(definition.toolContexts ?? {})) {
    names.forEach((tool, index) => { if (!definition.allowedTools.includes(tool)) fail("tool_context", `toolContexts.${context}[${index}]`); });
  }
  definition.instructionFiles.forEach((instruction, index) => {
    try { instructionPath(home, instruction); } catch { fail("instruction_path", `instructionFiles[${index}]`); }
  });
  return freeze(definition);
}

// Called once at module startup. Explicit homes and tool allowlists are only a fixture seam; no env override or hot
// reload can replace the process registry.
export function loadAgentRegistry({ agentHome = AGENT_HOME, toolAllowlist = TOOL_ALLOWLIST } = {}) {
  let home, entries;
  try {
    home = realpathSync(agentHome);
    entries = readdirSync(path.join(home, "agents"), { withFileTypes: true });
  } catch { throw new AgentRegistryError("unreadable", "agents"); }
  if (!entries.length) throw new AgentRegistryError("no_definitions", "agents");

  const failures = [];
  let omitted = 0;
  const collect = (error) => {
    if (failures.length < MAX_REPORTED_FAILURES) failures.push(error);
    else omitted++;
  };
  const definitions = new Map();
  const agentsDir = path.join(home, "agents");
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      collect(new AgentRegistryError("unexpected_entry", `agents/${entry.name}`));
      continue;
    }
    try {
      const definition = loadDefinition(home, agentsDir, entry, toolAllowlist);
      definitions.set(definition.id, definition);
    } catch (error) {
      if (!(error instanceof AgentRegistryError)) throw error;
      collect(error);
    }
  }

  // A malformed file can cause secondary reference errors, so check references only with a complete registry.
  if (!failures.length) {
    const contexts = new Set();
    for (const definition of definitions.values()) {
      const file = `agents/${definition.id}/agent.json`;
      let duplicateContext;
      for (const context of Object.keys(definition.toolContexts ?? {})) {
        if (contexts.has(context)) duplicateContext ??= context;
        contexts.add(context);
      }
      if (duplicateContext) {
        collect(new AgentRegistryError("duplicate_context", file, `toolContexts.${duplicateContext}`));
        continue;
      }
      const missingCallee = definition.callees.findIndex(callee => !definitions.has(callee));
      if (missingCallee !== -1) collect(new AgentRegistryError("unknown_callee", file, `callees[${missingCallee}]`));
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateAgentRegistryError(failures, omitted);

  return Object.freeze({
    ids: Object.freeze([...definitions.keys()]),
    get(id) {
      if (!definitions.has(id)) throw new Error(`Agent registry: unknown agent ${id}`);
      return definitions.get(id);
    },
  });
}

// #279: the registry loads while modules are still loading, before any entry point (server.js, the MCP server, eval and
// the CLIs) has its own handlers, so report the failures here and stop the process. Anything
// else is a defect and keeps its stack.
function loadProcessRegistry() {
  try {
    return loadAgentRegistry();
  } catch (error) {
    if (!(error instanceof AgentRegistryError)) throw error;
    for (const line of error.message.split("\n")) logError(line);
    process.exit(error.exitCode);
  }
}

export const agentRegistry = loadProcessRegistry();

export async function readAgentInstructions(id) {
  return Promise.all(agentRegistry.get(id).instructionFiles.map(async file => {
    const absolute = instructionPath(AGENT_HOME, file);
    return { path: absolute, content: await fs.readFile(absolute, "utf8") };
  }));
}
