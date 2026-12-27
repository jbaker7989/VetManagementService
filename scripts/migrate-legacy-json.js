#!/usr/bin/env node
// #209 DEP-04: the one-time legacy JSON import, an operator step before the first start. Startup never reads
// patients.json, visits.json, change logs or `.clinic-id`; this command does, from an explicit source directory, into
// the configured destination (the same VET_STORAGE / DATABASE_URL / VET_DATA_DIR the server opens).
// Output carries the outcome, closed codes and counts only: never paths, record values, clinic identifiers or
// driver text. See docs/devops/storage-authority.md ("One-time legacy JSON import").
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { createStore } from "../lib/store.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { selectAuthority } from "../lib/storage/select.js";
import { operatingMode } from "../lib/startupChecks.js";
import { createClinicIdentity } from "../lib/clinicIdentity.js";
import { readLegacySource } from "../lib/storage/legacyImport.js";
import { LegacyImportRefusal, decideLegacyImport, legacyImportReport } from "../lib/legacyJsonImport.js";
import { AUTHORITY_FILE } from "../lib/store.js";

export const USAGE = `Usage: npm run migrate:legacy-json -- --source <legacy data dir> [options]
  --source <dir>      legacy data directory: patients.json, visits.json, backups/changes{.1,}.jsonl, .clinic-id
  --data-dir <dir>    destination data directory (default VET_DATA_DIR or agent-home/memory); retained copies go to
                      its backups/legacy-import-<time>/ (also for PostgreSQL)
  --clinic-id <id>    expected clinic (default VET_CLINIC_ID); must agree with the source marker and the database
  --dry-run           validate and report the decision; imports nothing, retains nothing and never creates a
                      database (opening an existing one may repair its compatibility projection, as any open does)
  --json              one JSON object on stdout
Destination: VET_STORAGE=postgres with DATABASE_URL, else SQLite in the data directory. Production needs VET_STORAGE.
Exit codes: 0 imported or already imported, 2 refused, 1 usage or storage error.`;

// Fixed, value-free usage/configuration errors (exit 1).
class UsageError extends Error {
  constructor(message) { super(message); this.name = "UsageError"; this.expose = true; }
}

export function migrateOptions(args, env = process.env) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: {
      source: { type: "string" },
      "data-dir": { type: "string", default: env.VET_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent-home", "memory") },
      "clinic-id": { type: "string" },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    } }));
  } catch { throw new UsageError("Unknown or malformed option"); }
  if (!values.source) throw new UsageError("--source is required");
  return { source: path.resolve(values.source), dataDir: path.resolve(values["data-dir"]), clinicId: values["clinic-id"], dryRun: values["dry-run"], json: values.json };
}

// The destination from the same settings the server reads. Production must name VET_STORAGE explicitly, so a shell
// missing the deployment's settings cannot import into a stray SQLite file (as `npm run export`, #238 D3).
function destination(env, clinicFlag) {
  const mode = operatingMode(env, { fallback: "development" });
  if (mode === "production" && !String(env.VET_STORAGE ?? "").trim()) throw new UsageError("Production import needs VET_STORAGE set to postgres or sqlite");
  let clinicId;
  try { clinicId = createClinicIdentity({ VET_CLINIC_ID: clinicFlag ?? env.VET_CLINIC_ID }).clinicId; }
  catch { throw new UsageError("The clinic identifier is not a stable clinic identifier"); }
  return { config: readStorageConfig(env), clinicId };
}

// `loaders` is the selectAuthority test seam; `storeOptions` carries fault-injection hooks for tests only.
export async function migrateLegacyJson({ source, dataDir, clinicId: clinicFlag, dryRun = false }, { env = process.env, loaders, storeOptions = {} } = {}) {
  const { config, clinicId } = destination(env, clinicFlag);
  // Validate the whole source before any storage is opened or created.
  const legacy = await readLegacySource(source);
  if (!legacy.files.some(({ name }) => name === "patients.json" || name === "visits.json")) throw new LegacyImportRefusal("NO_SOURCE");
  const authority = selectAuthority(config, loaders);
  const counts = { patientCount: legacy.patients.length, visitCount: legacy.visits.length, changeCount: legacy.changes.length };
  // A dry run against an absent SQLite database decides against an empty target and creates nothing.
  if (dryRun && !authority && !existsSync(path.join(dataDir, AUTHORITY_FILE))) {
    const decision = decideLegacyImport({ source: legacy, configuredClinicId: clinicId,
      target: { patientCount: 0, visitCount: 0, revisionCount: 0, provenance: null, boundClinicId: null } });
    if (decision.action === "refuse") throw new LegacyImportRefusal(decision.code);
    return { outcome: "would_import", ...counts, sources: legacy.files.map(({ name, sha256, size }) => ({ name, sha256, size })) };
  }
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json"), authority, ...storeOptions });
  try {
    if (!dryRun) await store.checkReady(); // the same readiness gates the server applies, before any import write
    return await store.importLegacyJson(legacy, { clinicId, dryRun });
  } finally { await store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let options;
  try { options = migrateOptions(process.argv.slice(2)); }
  catch (error) {
    console.error(`legacy-json import: ${error.expose ? error.message : "invalid options"}\n${USAGE}`);
    process.exit(1);
  }
  const print = (result, stream) => stream(options.json ? JSON.stringify(result) : legacyImportReport(result));
  try {
    print(await migrateLegacyJson(options), console.log);
  } catch (error) {
    if (error instanceof LegacyImportRefusal || error?.code === "LEGACY_INVALID" || error?.code === "CLINIC_BINDING_INVALID") {
      print({ outcome: "refused", code: error instanceof LegacyImportRefusal ? error.code : error.code === "LEGACY_INVALID" ? "SOURCE_INVALID" : "SOURCE_MARKER_INVALID" }, console.error);
      process.exitCode = 2;
    } else if (error instanceof UsageError) {
      console.error(`legacy-json import: ${error.message}`);
      process.exitCode = 1;
    } else {
      // Storage or driver errors can carry a connection string or path: only a closed code is printed.
      print({ outcome: "failed", code: typeof error?.code === "string" && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : "STORAGE_ERROR" }, console.error);
      process.exitCode = 1;
    }
  }
}
