import path from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, realpathSync, openSync, fstatSync, closeSync, promises as fs } from "node:fs";
import { z } from "zod";
import { TOOL_ALLOWLIST } from "./tools.js";
import { TRIGGER_EVENTS } from "./events.js";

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
  evalSuite: z.enum(["clinical", "rx", "none"]), // "none": no suite yet, so keep the agent off for real clinics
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

function instructionPath(home, file) {
  const fail = () => { throw new Error(`instruction file ${file} is missing or outside agent-home`); };
  if (path.isAbsolute(file) || path.extname(file) !== ".md") fail();
  const candidate = path.resolve(home, file);
  const inside = target => target.startsWith(`${home}${path.sep}`);
  if (!inside(candidate)) fail();
  let descriptor;
  try {
    if (!inside(realpathSync(candidate))) fail();
    // Validate access without loading another agent's prompt into this session.
    // Only readAgentInstructions loads the selected agent's instruction bytes.
    descriptor = openSync(candidate, "r");
    if (!fstatSync(descriptor).isFile()) fail();
  } catch { fail(); }
  finally { if (descriptor !== undefined) closeSync(descriptor); }
  return candidate;
}

// Called once at module startup. Explicit homes are only a fixture seam; no env
// override or hot reload can replace the process registry.
export function loadAgentRegistry({ agentHome = AGENT_HOME } = {}) {
  const home = realpathSync(agentHome);
  const definitions = new Map();
  const agentsDir = path.join(home, "agents");
  for (const entry of readdirSync(agentsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) throw new Error(`Agent registry: unexpected entry ${entry.name}`);
    const label = `Agent registry ${entry.name}/agent.json`;
    try {
      const definition = agentDefinitionSchema.parse(JSON.parse(readFileSync(path.join(agentsDir, entry.name, "agent.json"), "utf8")));
      if (definition.id !== entry.name) throw new Error(`id must match directory ${entry.name}`);
      for (const name of definition.allowedTools) {
        if (!Object.hasOwn(TOOL_ALLOWLIST, name)) throw new Error(`unknown tool ${name}`);
        const capability = TOOL_ALLOWLIST[name];
        if (capability.access === "write" && capability.gate !== "propose") throw new Error(`write tool ${name} requires propose`);
      }
      for (const [context, names] of Object.entries(definition.toolContexts ?? {})) {
        for (const name of names) if (!definition.allowedTools.includes(name)) throw new Error(`toolContexts.${context}: tool ${name} is not allowed`);
      }
      for (const file of definition.instructionFiles) instructionPath(home, file);
      definitions.set(definition.id, freeze(definition));
    } catch (error) {
      throw new Error(`${label}: ${error.message}`, { cause: error });
    }
  }
  if (!definitions.size) throw new Error("Agent registry: no definitions found");
  const contexts = new Set();
  for (const definition of definitions.values()) {
    for (const context of Object.keys(definition.toolContexts ?? {})) {
      if (contexts.has(context)) throw new Error(`Agent registry ${definition.id}: duplicate tool context ${context}`);
      contexts.add(context);
    }
    for (const callee of definition.callees) {
      if (!definitions.has(callee)) throw new Error(`Agent registry ${definition.id}: unknown callee ${callee}`);
    }
  }
  return Object.freeze({
    ids: Object.freeze([...definitions.keys()]),
    get(id) {
      if (!definitions.has(id)) throw new Error(`Agent registry: unknown agent ${id}`);
      return definitions.get(id);
    },
  });
}

export const agentRegistry = loadAgentRegistry();

export async function readAgentInstructions(id) {
  return Promise.all(agentRegistry.get(id).instructionFiles.map(async file => {
    const absolute = instructionPath(AGENT_HOME, file);
    return { path: absolute, content: await fs.readFile(absolute, "utf8") };
  }));
}
