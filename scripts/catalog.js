#!/usr/bin/env node
// #138 DB-05 operator CLI for the versioned catalog in the clinic database (SQLite or PostgreSQL via VET_STORAGE).
// Not exposed over HTTP. Every load and activation is one audited database transaction under the system principal
// "catalog-cli" of VET_CLINIC_ID; a store bound to another clinic refuses it. Running services pick up an activation
// on their next refresh (the recovery interval), or at their next start.
//
//   node scripts/catalog.js status                               active version, loaded versions and activations
//   node scripts/catalog.js load [--dir agent-home/rx]          verify the manifest hashes, load the version (idempotent)
//   node scripts/catalog.js activate --version YYYY-MM [--min-drugs N] [--max-removal-percent N] [--accept-gates]
//   node scripts/catalog.js rollback --version YYYY-MM ...       activate an earlier loaded version (same checks)
// Common: [--data-dir <dir>] (SQLite clinic data, default agent-home/memory or VET_DATA_DIR).
// Exit codes: 0 done (or already in that state), 1 usage or unexpected failure, 2 refused (nothing changed).
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createStore } from "../lib/store.js";
import { configuredAuthority } from "../lib/storage/select.js";
import { createClinicIdentity } from "../lib/clinicIdentity.js";
import { readCatalogArtifacts, CATALOG_VERSION } from "../lib/rx/catalogArtifacts.js";
import { activateCatalogVersion, catalogStatus, loadCatalogVersion } from "../lib/rx/catalogStore.js";
import { DEFAULT_ARTIFACTS_DIR } from "../lib/referenceData.js";
import { log, logError } from "../lib/log.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "Usage: node scripts/catalog.js status|load|activate|rollback [--dir <artefacts>] [--version YYYY-MM] [--min-drugs N] [--max-removal-percent N] [--accept-gates] [--data-dir <dir>]";
const REFUSED = new Set(["version_conflict", "unknown_version", "gates_tripped", "permission_denied", "artifact_mismatch", "artifact_missing",
  "artifact_unlisted", "invalid_manifest", "invalid_content", "missing_manifest", "AUDIT_CLINIC_MISMATCH"]);

export async function runCatalogCli(argv = process.argv.slice(2), { env = process.env, out = log, err = logError } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: {
      dir: { type: "string" }, version: { type: "string" }, "data-dir": { type: "string" },
      "min-drugs": { type: "string" }, "max-removal-percent": { type: "string" }, "accept-gates": { type: "boolean", default: false },
    } });
  } catch { err(USAGE); return 1; }
  const { values, positionals: [command, ...extra] } = parsed;
  if (!["status", "load", "activate", "rollback"].includes(command) || extra.length) { err(USAGE); return 1; }
  if (["activate", "rollback"].includes(command) && !CATALOG_VERSION.test(values.version ?? "")) { err("catalog: --version YYYY-MM is required"); return 1; }
  const number = (name) => {
    if (values[name] === undefined) return undefined;
    if (!/^\d+(\.\d+)?$/.test(values[name])) throw Object.assign(new Error(`--${name} must be a number`), { usage: true });
    return Number(values[name]);
  };
  let gates;
  try { gates = { ...(number("min-drugs") !== undefined ? { minDrugs: number("min-drugs") } : {}), ...(number("max-removal-percent") !== undefined ? { maxRemovalPercent: number("max-removal-percent") } : {}) }; }
  catch (error) { err(`catalog: ${error.message}`); return 1; }

  const dataDir = path.resolve(values["data-dir"] ?? env.VET_DATA_DIR ?? path.join(ROOT, "agent-home", "memory"));
  const store = createStore({ patientsPath: path.join(dataDir, "patients.json"), visitsPath: path.join(dataDir, "visits.json"), authority: configuredAuthority(env) });
  const actor = createClinicIdentity(env).system("catalog-cli");
  try {
    await store.checkReady?.();
    const authority = store.authority;
    if (command === "status") {
      const status = await catalogStatus({ authority });
      out(`catalog: active ${status.active?.catalogVersion ?? "none"}`);
      for (const version of status.versions) out(`catalog: ${version.catalogVersion} ${version.drugCount} drugs loaded ${version.loadedAt} manifest ${version.manifestHash.slice(0, 12)}`);
      for (const row of status.activations) out(`catalog: activation ${row.seq} ${row.catalogVersion} (previous ${row.previousVersion ?? "none"}) at ${row.activatedAt} by ${row.activatedBy}`);
      return 0;
    }
    if (command === "load") {
      const candidate = await readCatalogArtifacts(path.resolve(values.dir ?? DEFAULT_ARTIFACTS_DIR));
      const result = await loadCatalogVersion({ authority, candidate, actor });
      out(`catalog: ${result.status} ${result.catalogVersion} (manifest ${result.manifestHash.slice(0, 12)})`);
      return 0;
    }
    const result = await activateCatalogVersion({ authority, catalogVersion: values.version, actor, gates, acceptGates: values["accept-gates"] });
    out(result.status === "already_active" ? `catalog: ${result.catalogVersion} is already active`
      : `catalog: activated ${result.catalogVersion} (previous ${result.previousVersion ?? "none"})`);
    return 0;
  } catch (error) {
    const code = error?.code;
    if (REFUSED.has(code)) {
      err(`catalog: refused (${code}${error.artifact ? ` ${error.artifact}` : ""}${code === "version_conflict" || code === "unknown_version" ? ` ${values.version ?? error.message.match(/\d{4}-\d{2}/)?.[0] ?? ""}` : ""})`.replace(/ \)$/, ")"));
      for (const gate of error.gates ?? []) err(`catalog: gate ${gate.id} ${gate.tripped ? "TRIPPED" : "pass"}: ${gate.reason}`);
      return 2;
    }
    err(`catalog: failed (${typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "error"})`);
    return 1;
  } finally {
    await store.close?.().catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCatalogCli();
}
