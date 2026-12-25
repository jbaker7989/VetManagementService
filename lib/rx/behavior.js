// MA-25: a digest of everything that decides what the Rx agent answers. An eval report is evidence only for the
// behaviour it measured, so the report carries this digest and enablement compares it (lib/rx/enablement.js).
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIRECTORIES = [["agent-home/agents/rx-recommendation", /\.(md|json)$/], ["agent-home/rx", /\.json$/], ["lib/rx", /\.js$/]];
const FILES = ["agent-home/settings.json", "lib/rxAgent.js", "lib/tools.js", "lib/modelViews.js", "lib/agentModel.js", "lib/agents/budget.js"];
// Administration of the gate itself, not behaviour of the agent.
const EXCLUDED = new Set(["lib/rx/enablement.js", "lib/rx/refreshCycle.js", "lib/rx/uiContracts.js", "agent-home/rx/catalog-diff.json"]);

export function rxBehaviorFiles() {
  const listed = DIRECTORIES.flatMap(([dir, pattern]) => readdirSync(path.join(ROOT, dir)).filter((name) => pattern.test(name)).map((name) => `${dir}/${name}`));
  return [...listed, ...FILES].filter((file) => !EXCLUDED.has(file)).sort().map((file) => path.join(ROOT, file));
}

export async function rxBehaviorDigest({ read = readFile } = {}) {
  const hash = createHash("sha256");
  for (const file of rxBehaviorFiles()) {
    const content = createHash("sha256").update(await read(file)).digest("hex");
    hash.update(`${path.relative(ROOT, file).split(path.sep).join("/")}\0${content}\n`);
  }
  return hash.digest("hex");
}
