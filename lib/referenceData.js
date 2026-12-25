// #138 DB-05: the service's reference-data start-up step (server.js start(), before anything listens).
//
// prepareReferenceData() switches the catalog readers to database mode (no file fallback), imports the legacy roster
// file once, loads the reviewed catalog artefacts into the database (lib/rx/catalogStore.js deployCatalog), installs
// the ACTIVE database version for this process and checks the #48 staff links against the database roster.
// refreshActiveCatalog() re-reads the active pointer and installs a newly activated version, so an activation made by
// another replica or the operator CLI reaches every process (start() runs it on the recovery interval).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deployCatalog, readActiveCatalog } from "./rx/catalogStore.js";
import { activeCatalog, installActiveCatalog, requireDatabaseCatalog } from "./rx/activeCatalog.js";
import { validateRosterStaffLinks } from "./veterinarians.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_ARTIFACTS_DIR = path.join(ROOT, "agent-home", "rx");
export const DEFAULT_ROSTER_PATH = path.join(ROOT, "agent-home", "veterinarians.json");

export async function refreshActiveCatalog({ authority }) {
  const current = activeCatalog();
  const pointer = await authority.read(async (tx) => await tx.getActiveCatalog());
  if (!pointer) return current;
  if (current && current.catalogVersion === pointer.catalogVersion && current.activationSeq === pointer.seq) return current;
  const bundle = await readActiveCatalog({ authority });
  return bundle ? installActiveCatalog(bundle) : current;
}

export async function prepareReferenceData({
  store, roster, env = process.env, artifactsDir = DEFAULT_ARTIFACTS_DIR, rosterPath = DEFAULT_ROSTER_PATH, gates, actor, now,
}) {
  const authority = store.authority;
  requireDatabaseCatalog();
  await store.checkReady?.();
  const clinicId = (await authority.read(async (tx) => await tx.getMeta("clinic_id"))) ?? env.VET_CLINIC_ID ?? null;
  const system = actor ?? { type: "system", id: "catalog", clinicId, role: "service" };
  const imported = await roster.importLegacy({ path: rosterPath, actor: { ...system, id: "roster-import" } });
  const deployed = await deployCatalog({ authority, dir: artifactsDir, actor: system, gates, now });
  if (!deployed.bundle) throw new Error("No active catalog version in the database");
  const bundle = installActiveCatalog(deployed.bundle);
  validateRosterStaffLinks(await roster.list(), env);
  return { roster: imported, load: deployed.load, activation: deployed.activation, bundle };
}
