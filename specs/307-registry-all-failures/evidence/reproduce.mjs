import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const directory = mkdtempSync(path.join(process.argv[2], "registry-reproduction-"));
for (const file of ["lib", "server.js", "package.json", "agent-home/mcp"]) {
  cpSync(path.join(root, file), path.join(directory, file), { recursive: true });
}
symlinkSync(path.join(root, "node_modules"), path.join(directory, "node_modules"));
const home = path.join(directory, "agent-home");
const invalidJson = path.join(home, "agents", "alpha");
const unknownTool = path.join(home, "agents", "beta");
mkdirSync(invalidJson, { recursive: true });
mkdirSync(unknownTool, { recursive: true });
writeFileSync(path.join(home, "instructions.md"), "Synthetic instructions");
writeFileSync(path.join(invalidJson, "agent.json"), '{"displayName": canary-307-synthetic}');
writeFileSync(path.join(unknownTool, "agent.json"), JSON.stringify({
  id: "beta", displayName: "Synthetic", instructionFiles: ["instructions.md"], allowedTools: ["canary-307-synthetic"],
  roles: ["veterinarian"], callees: [], triggers: [], outputSchema: "text", evalSuite: "none", timeoutMs: null,
  budget: { maxTokens: null, maxCostUsd: null },
}));

for (const entry of ["server.js", "agent-home/mcp/server.js"]) {
  const result = spawnSync(process.execPath, [entry], {
    cwd: directory, encoding: "utf8", input: "", timeout: 15000,
    env: { PATH: process.env.PATH, DOTENV_CONFIG_PATH: "/dev/null", VET_MODE: "development", PORT: "0",
      VET_DATA_DIR: path.join(directory, "data") },
  });
  if (result.error) throw result.error;
  console.log(`${entry} exit: ${result.status}`);
  console.log(`stdout: ${JSON.stringify(result.stdout)}`);
  console.log(result.stderr.trimEnd());
}
