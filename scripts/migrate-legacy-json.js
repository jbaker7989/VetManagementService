#!/usr/bin/env node
// #209 DEP-04: the one-time legacy JSON import, an operator step before the first start. Startup never reads
// patients.json, visits.json, change logs or `.clinic-id`; this command does, from an explicit source directory, into
// the configured destination (the same VET_STORAGE / DATABASE_URL / VET_DATA_DIR the server opens).
// Output carries fixed diagnostics, outcome codes and counts without sensitive values.
// See docs/devops/storage-authority.md ("One-time legacy JSON import").
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { AUTHORITY_FILE, createStore } from "../lib/store.js";
import { readStorageConfig } from "../lib/storage/config.js";
import { selectAuthority } from "../lib/storage/select.js";
import { operatingMode } from "../lib/startupChecks.js";
import { createClinicIdentity } from "../lib/clinicIdentity.js";
import { readLegacySource, staleStagingReport, sweepStaleStaging } from "../lib/storage/legacyImport.js";
import { LegacyImportRefusal, decideLegacyImport, legacyImportReport } from "../lib/legacyJsonImport.js";
import { StorageError } from "../lib/storage/errors.js";

export const USAGE = `Usage: npm run migrate:legacy-json -- --source <legacy data dir> [options]
  --source <dir>      legacy data directory: patients.json, visits.json, backups/changes{.1,}.jsonl, .clinic-id
  --data-dir <dir>    destination data directory (default VET_DATA_DIR or agent-home/memory); retained copies go to
                      its backups/legacy-import-<time>/ (also for PostgreSQL)
  --clinic-id <id>    expected clinic (default VET_CLINIC_ID); must agree with the source marker and the database
  --dry-run           validate and report the decision; imports nothing, retains nothing and never creates a
                      database (opening an existing one may repair its compatibility projection, as any open does)
  --json              one JSON object on stdout
Destination: VET_STORAGE=postgres with DATABASE_URL, else SQLite in the data directory. Production needs VET_STORAGE.
Stale .legacy-import-staging-* directories (older than 1h) are reported as a count; an import removes them while it
holds the destination's import lock. A second import waits for that lock (up to 6 s), then is refused (IMPORT_IN_PROGRESS).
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

// #293: the destination's exclusive import lock (authority.acquireLock, #140: a fenced lease on SQLite, a session
// advisory lock on PostgreSQL). A non-dry run holds it from after the readiness check through retention and commit, so
// stale staging directories are removed only while no other import of this command can be staging copies.
// A second import waits for the lock (bounded), so concurrent runs still end as one `imported` and the rest
// `already_imported`. A killed holder's lock goes with its PostgreSQL session at once; on SQLite its lease lapses within
// the TTL (renewed every TTL/3 and before a write gives up the writer lock), so a rerun after a kill waits out the
// remaining lease. A contender can hit SQLite write contention even before its first lock claim, during readiness.
export const IMPORT_LOCK = "legacy-json-import";
const IMPORT_LOCK_TTL_MS = 5000;
export const IMPORT_LOCK_WAIT_MS = 6000; // just past the SQLite lease TTL, so a rerun after a kill proceeds
const IMPORT_LOCK_POLL_MS = 100;

export async function acquireImportLock(authority, waitMs, checkReady) {
  const deadline = performance.now() + waitMs;
  do {
    try {
      if (checkReady) {
        await checkReady();
        checkReady = undefined;
      }
      const lock = await authority.acquireLock(IMPORT_LOCK, { ttlMs: IMPORT_LOCK_TTL_MS });
      if (lock) return lock;
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== "STORAGE_BUSY") throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(IMPORT_LOCK_POLL_MS, remaining)));
  } while (performance.now() < deadline);
  return null;
}

// Both the count and the incomplete-scan diagnostic can accompany a result or an error.
function withStaging(target, staging) {
  if ((staging?.found || staging?.checked === false) && target !== null && typeof target === "object") {
    return Object.assign(target, { staleStaging: staging });
  }
  return target;
}

// `loaders` is the selectAuthority test seam; `storeOptions` carries fault-injection hooks for tests only; `lockWaitMs`
// bounds the wait for the import lock (tests shorten it).
export async function migrateLegacyJson({ source, dataDir, clinicId: clinicFlag, dryRun = false }, { env = process.env, loaders, storeOptions = {}, lockWaitMs = IMPORT_LOCK_WAIT_MS } = {}) {
  const { config, clinicId } = destination(env, clinicFlag);
  // Validate the whole source before any storage is opened or created.
  const legacy = await readLegacySource(source);
  if (!legacy.files.some(({ name }) => name === "patients.json" || name === "visits.json")) throw new LegacyImportRefusal("NO_SOURCE");
  const authority = selectAuthority(config, loaders);
  const counts = { patientCount: legacy.patients.length, visitCount: legacy.visits.length, changeCount: legacy.changes.length };
  const backupDir = path.join(dataDir, "backups");
  // A dry run only reports stale staging directories: it takes no lock and removes nothing.
  if (dryRun) {
    const staging = await sweepStaleStaging(backupDir, { remove: false });
    // A dry run against an absent SQLite database decides against an empty target and creates nothing.
    if (!authority && !existsSync(path.join(dataDir, AUTHORITY_FILE))) {
      const decision = decideLegacyImport({ source: legacy, configuredClinicId: clinicId,
        target: { patientCount: 0, visitCount: 0, revisionCount: 0, provenance: null, boundClinicId: null } });
      if (decision.action === "refuse") throw withStaging(new LegacyImportRefusal(decision.code), staging);
      return withStaging({ outcome: "would_import", ...counts, sources: legacy.files.map(({ name, sha256, size }) => ({ name, sha256, size })) }, staging);
    }
    const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json"), authority, ...storeOptions });
    try {
      return withStaging(await store.importLegacyJson(legacy, { clinicId, dryRun }), staging);
    } catch (error) { throw withStaging(error, staging); } finally { await store.close(); }
  }
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json"),
    authority, waitForSqliteSetup: false, ...storeOptions });
  let staging;
  try {
    // Keep the readiness gates before taking the lock. SQLite retries their writes within the claim budget.
    if (authority) await store.checkReady();
    const lock = await acquireImportLock(store.authority, lockWaitMs, authority ? undefined : store.checkReady);
    if (!lock) throw new LegacyImportRefusal("IMPORT_IN_PROGRESS");
    try {
      // Before this attempt stages anything, so it can never remove its own directory.
      staging = await sweepStaleStaging(backupDir, { remove: true });
      return withStaging(await store.importLegacyJson(legacy, { clinicId, dryRun }), staging);
    } finally { await lock.release().catch(() => {}); } // else the lease expires, or the session ends at close
  } catch (error) { throw withStaging(error, staging); } finally { await store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let options;
  try { options = migrateOptions(process.argv.slice(2)); }
  catch (error) {
    console.error(`legacy-json import: ${error.expose ? error.message : "invalid options"}\n${USAGE}`);
    process.exit(1);
  }
  const print = (result, stream) => {
    if (options.json) return stream(JSON.stringify(result));
    stream(legacyImportReport(result));
    if (result.retentionCleanup) stream(`legacy-json import: ${result.retentionCleanup}`);
    const line = staleStagingReport(result.staleStaging);
    if (line) stream(line);
  };
  try {
    print(await migrateLegacyJson(options), console.log);
  } catch (error) {
    const diagnostics = {
      ...(error?.retentionCleanup ? { retentionCleanup: "a retained copy may remain; see the runbook" } : {}),
      ...(error?.staleStaging ? { staleStaging: error.staleStaging } : {}),
    };
    if (error instanceof LegacyImportRefusal || error?.code === "LEGACY_INVALID" || error?.code === "CLINIC_BINDING_INVALID") {
      print({ outcome: "refused", code: error instanceof LegacyImportRefusal ? error.code : error.code === "LEGACY_INVALID" ? "SOURCE_INVALID" : "SOURCE_MARKER_INVALID", ...diagnostics }, console.error);
      process.exitCode = 2;
    } else if (error instanceof UsageError) {
      console.error(`legacy-json import: ${error.message}`);
      process.exitCode = 1;
    } else {
      // Storage or driver errors can carry a connection string or path: only a closed code is printed.
      print({ outcome: "failed", code: typeof error?.code === "string" && /^[A-Z_]{1,40}$/.test(error.code) ? error.code : "STORAGE_ERROR", ...diagnostics }, console.error);
      process.exitCode = 1;
    }
  }
}
