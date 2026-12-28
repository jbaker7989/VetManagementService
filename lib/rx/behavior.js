// MA-25: a digest of everything that decides what the Rx agent answers. An eval report is evidence only for the
// behaviour it measured, so the report carries this digest and enablement compares it (lib/rx/enablement.js).
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activeCatalog, activeCatalogGeneration } from "./activeCatalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIRECTORIES = [["agent-home/agents/rx-recommendation", /\.(md|json)$/], ["lib/rx", /\.js$/]];
// #138: the manifest hash identifies a whole catalog release, on disk or active in the database, so a report made from the
// reviewed files is valid for the same release once it is loaded, and for no other.
const CATALOG = "agent-home/rx/catalog-manifest.json";
const FILES = [CATALOG, "agent-home/settings.json", "lib/rxAgent.js", "lib/tools.js", "lib/modelViews.js", "lib/modelDataInventory.js",
  "lib/modelPrivacy.js", "lib/agentModel.js", "lib/agents/budget.js"];
// Administration of the gate itself, not behaviour of the agent.
const EXCLUDED = new Set(["lib/rx/enablement.js", "lib/rx/refreshCycle.js", "lib/rx/uiContracts.js", "lib/rx/catalogStore.js", "lib/rx/catalogArtifacts.js"]);

export function rxBehaviorFiles() {
  const listed = DIRECTORIES.flatMap(([dir, pattern]) => readdirSync(path.join(ROOT, dir)).filter((name) => pattern.test(name)).map((name) => `${dir}/${name}`));
  return [...listed, ...FILES].filter((file) => !EXCLUDED.has(file)).sort().map((file) => path.join(ROOT, file));
}

export async function rxBehaviorDigest({ read = readFile } = {}) {
  const hash = createHash("sha256");
  for (const file of rxBehaviorFiles()) {
    const active = file === path.join(ROOT, CATALOG) ? activeCatalog() : null;
    const content = active?.manifestHash ?? createHash("sha256").update(await read(file)).digest("hex");
    hash.update(`${path.relative(ROOT, file).split(path.sep).join("/")}\0${content}\n`);
  }
  return hash.digest("hex");
}

// Computed once per active catalog version; everything else is fixed for the life of the process.
let cached;
export function currentRxBehavior() {
  const generation = activeCatalogGeneration();
  if (cached?.generation !== generation) cached = { generation, digest: rxBehaviorDigest() };
  return cached.digest;
}
