// #279 reproduction: copy server.js and lib/ into a temp tree with a synthetic agent home, break
// agents/clinic/agent.json with a canary string, start `node server.js`, and print exit code and stderr.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CANARY = "CANARY-279-synthetic";
const cases = {
  invalid_json: () => `{"id": "clinic", "displayName": ${CANARY}}`,
  unknown_tool: (d) => JSON.stringify({ ...d, allowedTools: [...d.allowedTools, CANARY.toLowerCase()] }),
};
for (const [name, make] of Object.entries(cases)) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vet-279-repro-"));
  try {
    cpSync(path.join(root, "lib"), path.join(dir, "lib"), { recursive: true });
    for (const file of ["server.js", "package.json"]) cpSync(path.join(root, file), path.join(dir, file));
    const home = path.join(dir, "agent-home");
    mkdirSync(home);
    for (const file of ["AGENTS.md", "brain", "agents"]) cpSync(path.join(root, "agent-home", file), path.join(home, file), { recursive: true });
    symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
    const config = path.join(home, "agents", "clinic", "agent.json");
    writeFileSync(config, make(JSON.parse(readFileSync(config, "utf8"))));
    const r = spawnSync(process.execPath, ["server.js"], { cwd: dir, encoding: "utf8", timeout: 15000,
      env: { ...process.env, VET_MODE: "development", VET_DATA_DIR: path.join(dir, "data"), PORT: "0", VET_EVAL_API_KEY: "" } });
    const lines = r.stderr.split("\n").filter(Boolean);
    console.log(`--- case ${name}: exit=${r.status} stderrLines=${lines.length} stackFrames=${lines.filter(l => /^\s+at /.test(l)).length} canary=${/canary/i.test(r.stderr)}`);
    console.log(r.stderr.replaceAll(realpathSync(dir), "<tmp>").replaceAll(dir, "<tmp>").trimEnd());
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
