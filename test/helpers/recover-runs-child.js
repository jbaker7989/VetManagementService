// Real separate recovery process for #17 lease tests: runs recoverExpiredRuns once (optionally after a
// start barrier so two recoverers race) and prints how many runs it closed.
// Usage: node recover-runs-child.js <dataDir> [startAtEpochMs]
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { recoverExpiredRuns } from "../../lib/workflowAudit.js";

const [dataDir, startAt] = process.argv.slice(2);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
await store.listPatients();
if (startAt) await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(startAt) - Date.now())));
const closed = await recoverExpiredRuns({ dataStore: store, actor: { type: "system", id: "recovery", clinicId: null, role: "service" } });
process.stdout.write(`${JSON.stringify({ closed })}\n`);
await store.close();
