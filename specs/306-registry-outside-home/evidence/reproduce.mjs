import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAgentRegistry, AgentRegistryError } from "../../../lib/agents/registry.js";

const definition = {
  id: "clinic", displayName: "Synthetic clinic", instructionFiles: ["instructions.md"], allowedTools: [],
  roles: ["veterinarian"], callees: [], triggers: [], outputSchema: "text", evalSuite: "none", timeoutMs: null,
  budget: { maxTokens: null, maxCostUsd: null },
};

for (const shape of ["definition-file", "agent-directory", "agents-parent"]) {
  const root = mkdtempSync(path.join(os.tmpdir(), "vet-306-repro-"));
  try {
    const home = path.join(root, "agent-home");
    const agents = path.join(home, "agents");
    const outside = path.join(root, "agent-home-sibling");
    mkdirSync(home);
    mkdirSync(path.join(outside, "clinic"), { recursive: true });
    writeFileSync(path.join(home, "instructions.md"), "Synthetic instructions");
    const target = path.join(outside, "clinic", "agent.json");
    writeFileSync(target, JSON.stringify(definition));
    if (shape === "agents-parent") {
      symlinkSync(outside, agents, "dir");
    } else if (shape === "agent-directory") {
      mkdirSync(agents);
      symlinkSync(path.dirname(target), path.join(agents, "clinic"), "dir");
    } else {
      mkdirSync(path.join(agents, "clinic"), { recursive: true });
      symlinkSync(target, path.join(agents, "clinic", "agent.json"), "file");
    }
    try {
      const registry = loadAgentRegistry({ agentHome: home });
      console.log(`${shape}: loaded ${registry.ids.join(", ")}`);
    } catch (error) {
      if (!(error instanceof AgentRegistryError)) throw error;
      console.log(`${shape}: refused ${error.file} (${error.reason})`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
