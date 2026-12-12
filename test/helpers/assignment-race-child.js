// #24: a real separate process that opens the clinic store and performs ONE check-in assignment through the
// normal domain service (lib/assignment.js), used by the multiprocess race test.
// Usage: node assignment-race-child.js <dataDir> <syncDir> <name> <peer> <json {mode?, patientId, input, rosterPath, visitId}>
//   mode "assign" (default): one assignVeterinarian call.
//   mode "close": waits for <peer>.read, closes visitId through the store, THEN writes <name>.read.
//
// Test-only scheduling barrier: right after this process has really read the patient's visits from SQLite it
// writes <syncDir>/<name>.read and waits until <syncDir>/<peer>.read exists or 1500 ms pass. The pre-fix code
// reads through dataStore.listVisits (wrapped here); the fixed code reads inside the write transaction and calls
// the store's opt-in hooks.assignmentRead seam. Neither the datastore, its transaction nor the decision is mocked.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assignVeterinarian } from "../../lib/assignment.js";
import { createStore } from "../../lib/store.js";
import { createVeterinarianRoster } from "../../lib/veterinarians.js";

const [dataDir, syncDir, name, peer, raw] = process.argv.slice(2);
const { mode = "assign", patientId, input, rosterPath, visitId } = JSON.parse(raw);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");

let barrierHits = 0;
async function barrier() {
  barrierHits += 1;
  writeFileSync(path.join(syncDir, `${name}.read`), "1");
  const deadline = Date.now() + 1500;
  while (!existsSync(path.join(syncDir, `${peer}.read`)) && Date.now() < deadline) await sleep(10);
}

const store = createStore({
  patientsPath: path.join(dataDir, "patients.json"),
  visitsPath: path.join(dataDir, "visits.json"),
  hooks: { assignmentRead: barrier },
});
const dataStore = { ...store, listVisits: async () => { const visits = await store.listVisits(); await barrier(); return visits; } };

out({ armed: name });
while (!existsSync(path.join(syncDir, "go"))) await sleep(5);
try {
  if (mode === "close") {
    while (!existsSync(path.join(syncDir, `${peer}.read`))) await sleep(5);
    const { record, event } = await store.mutateVisit({ id: visitId, status: "closed" }, { source: "ui", actor: { type: "staff", id: `staff-${name}`, clinicId: null, role: "staff" } });
    writeFileSync(path.join(syncDir, `${name}.read`), "1");
    out({ name, record, sequence: event.sequence });
  } else {
    const record = await assignVeterinarian({
      dataStore, roster: createVeterinarianRoster({ path: rosterPath }), patientId, input,
      context: { source: "ui", actor: { type: "staff", id: `staff-${name}`, clinicId: null, role: "staff" } },
    });
    out({ name, record, barrierHits });
  }
} catch (error) {
  out({ name, error: { status: error.status ?? null, code: error.code ?? null, message: error.message }, barrierHits });
  process.exitCode = 1;
} finally {
  await store.close();
}
