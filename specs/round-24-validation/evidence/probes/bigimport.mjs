import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import os from "node:os"; import path from "node:path";
const { migrateLegacyJson } = await import(process.cwd() + "/scripts/migrate-legacy-json.js");
for (const n of [10000, 50000]) {
  const src = await mkdtemp(path.join(os.tmpdir(), "p293-big-src-")), data = await mkdtemp(path.join(os.tmpdir(), "p293-big-data-"));
  await writeFile(path.join(src, "patients.json"), JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: "p-" + i, name: "Synthetic " + i, species: "dog", owner: { name: "Owner " + i } }))));
  await writeFile(path.join(src, "visits.json"), JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: "v-" + i, patientId: "p-" + i, treatmentLog: [{ note: "synthetic" }], costs: [{ amount: 10 }] }))));
  await writeFile(path.join(src, ".clinic-id"), "synthetic-clinic");
  const t = Date.now(); let t0 = t;
  const r = await migrateLegacyJson({ source: src, dataDir: data }, { env: { VET_STORAGE: "sqlite", VET_CLINIC_ID: "synthetic-clinic" }, storeOptions: { hooks: { beforeCommit: async () => { console.log(n, "records each: in tx until commit hook", Date.now() - t0, "ms"); } } } }).catch(e => ({ outcome: e.code }));
  console.log(n, "records each:", r.outcome, "total", Date.now() - t, "ms");
  await rm(src, { recursive: true, force: true }); await rm(data, { recursive: true, force: true });
}
