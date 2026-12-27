// #209: eval cases seed their own disposable clinic volume. Startup no longer imports legacy JSON, so the seed is
// written in the legacy layout and imported explicitly (the `npm run migrate:legacy-json` path) before any worker
// or session opens the store. Synthetic golden data only; never a clinic volume.
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

export async function seedEvalClinic(directory, { patients = [], visits = [] } = {}) {
  await writeFile(path.join(directory, 'patients.json'), JSON.stringify(patients));
  await writeFile(path.join(directory, 'visits.json'), JSON.stringify(visits));
  const [{ createStore }, { readLegacySource }] = await Promise.all([import('../store.js'), import('../storage/legacyImport.js')]);
  const store = createStore({ patientsPath: path.join(directory, 'patients.json'), visitsPath: path.join(directory, 'visits.json') });
  try { await store.importLegacyJson(await readLegacySource(directory)); } finally { await store.close(); }
}
