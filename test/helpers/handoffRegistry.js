// #56 MA-14 fixture registry: a copy of the shipped agent-home whose definitions declare hand-off pairs. The shipped
// registry declares none (no agent has a hand-off tool yet), so tests load this copy through the #55 agentHome seam.
//   visit-summary -> bill-draft, rx-recommendation   bill-draft -> visit-summary, triage   (owner-reminder: none)
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadAgentRegistry } from "../../lib/agents/registry.js";

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../agent-home");
export const FIXTURE_CALLEES = Object.freeze({ "visit-summary": ["bill-draft", "rx-recommendation"], "bill-draft": ["visit-summary", "triage"] });

export function handoffRegistry(t, { callees = FIXTURE_CALLEES, timeoutMs = {} } = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), "vet-handoff-registry-"));
  t?.after?.(() => rmSync(home, { recursive: true, force: true }));
  cpSync(HOME, home, { recursive: true, filter: (source) => !source.includes(`${path.sep}node_modules`) });
  for (const id of new Set([...Object.keys(callees), ...Object.keys(timeoutMs)])) {
    const file = path.join(home, "agents", id, "agent.json");
    const definition = JSON.parse(readFileSync(file, "utf8"));
    if (Object.hasOwn(callees, id)) definition.callees = callees[id];
    if (Object.hasOwn(timeoutMs, id)) definition.timeoutMs = timeoutMs[id];
    writeFileSync(file, JSON.stringify(definition));
  }
  return loadAgentRegistry({ agentHome: home });
}
