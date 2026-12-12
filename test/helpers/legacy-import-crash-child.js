// #21 crash child: runs a real apply against the real SQLite authority and exits abruptly right
// after the first batch commits (before the next batch and before the run summary).
// argv: dataDir clinicId activityExportPath batchSize
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { runLegacyHistoryImport } from "../../lib/legacyHistoryImport.js";

const [dataDir, clinicId, exportPath, batchSize] = process.argv.slice(2);
const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json") });
await runLegacyHistoryImport({
  store, dataDir, clinicId, mode: "apply", activityExports: [exportPath], limits: { batchSize: Number(batchSize) },
  hooks: { onBatchCommitted: (batchNumber) => { if (batchNumber === 1) process.exit(9); } },
});
process.exit(0);
