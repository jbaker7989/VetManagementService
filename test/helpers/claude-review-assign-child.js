// Cycle 3 independent Claude review (#24): a REAL separate process that performs ONE store.assignOpenVisit with a
// caller-chosen request ID, so two processes can retry the SAME logical request concurrently against one SQLite
// volume. Usage: node claude-review-assign-child.js <dataDir> <syncDir> <json {requestId, actorId, input}>
import { existsSync } from "node:fs";
import path from "node:path";
import { createStore } from "../../lib/store.js";

const [dataDir, syncDir, raw] = process.argv.slice(2);
const { requestId, actorId, input } = JSON.parse(raw);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
await store.listPatients(); // open the authority before the race starts
process.stdout.write(`${JSON.stringify({ armed: true })}\n`);
while (!existsSync(path.join(syncDir, "go"))) await sleep(2);
try {
  const { record, replayed } = await store.assignOpenVisit(input, {
    source: "ui", requestId, actor: { type: "staff", id: actorId, clinicId: "north", role: "veterinarian" },
  });
  process.stdout.write(`${JSON.stringify({ record, replayed })}\n`);
} catch (error) {
  process.stdout.write(`${JSON.stringify({ error: { status: error.status ?? null, code: error.code ?? null } })}\n`);
} finally {
  await store.close();
}
