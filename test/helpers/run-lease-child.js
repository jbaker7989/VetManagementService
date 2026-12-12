// Real separate process for #17 run-lease tests: starts a leased workflow run (as an MCP connection
// does), prints it, then either SIGKILLs itself ("kill") or renews forever ("renew") until killed.
// Usage: node run-lease-child.js <dataDir> <kill|renew> <leaseMs>
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { createWorkflowAudit } from "../../lib/workflowAudit.js";

const [dataDir, mode, leaseMs] = process.argv.slice(2);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
const machine = { type: "integration", id: "mcp-lease", clinicId: null, role: "integration" };
const workflow = createWorkflowAudit({ dataStore: store, executor: machine, leaseMs: Number(leaseMs) });
const run = await workflow.startRun({ initiator: machine, source: "mcp" });
process.stdout.write(`${JSON.stringify({ runId: run.runId })}\n`);
if (mode === "kill") process.kill(process.pid, "SIGKILL");
setInterval(() => { workflow.renewRun(run).catch(() => process.exit(3)); }, Math.max(10, Math.floor(Number(leaseMs) / 4)));
