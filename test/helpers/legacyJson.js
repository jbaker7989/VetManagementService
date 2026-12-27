// #209 DEP-04: explicit import setup for tests that used to rely on bootstrap seeding. Startup no longer reads
// patients.json / visits.json, so a test that writes them and needs the records in its clinic imports them through
// the same path as `npm run migrate:legacy-json` (readLegacySource + store.importLegacyJson). Synthetic data only.
import path from "node:path";
import { createStore } from "../../lib/store.js";
import { readLegacySource } from "../../lib/storage/legacyImport.js";

const storePaths = (dir) => ({ patientsPath: path.join(dir, "patients.json"), visitsPath: path.join(dir, "visits.json") });

// Imports the legacy files in `sourceDir` into `store` (default: a plain store on `dataDir`, closed afterwards).
export async function importLegacyFixture(dataDir, { sourceDir = dataDir, store, clinicId = null } = {}) {
  const target = store ?? createStore(storePaths(dataDir));
  try {
    return await target.importLegacyJson(await readLegacySource(sourceDir), { clinicId });
  } finally {
    if (!store) await target.close();
  }
}
