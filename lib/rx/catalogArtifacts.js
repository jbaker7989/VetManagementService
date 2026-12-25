// #138 DB-05: the reviewed catalog release artefacts (agent-home/rx, built and reviewed in the refresh PR, #100/#101)
// verified against their manifest BEFORE anything is written to the database.
//
// The manifest's `artifacts` section lists the SHA-256 and byte size of every loaded file. A load is refused when the
// section is missing, a listed file is missing or differs, or a present loadable file is not listed. The manifest hash
// (SHA-256 of the manifest file's bytes) plus catalogVersion is the load's idempotency key (lib/rx/catalogStore.js).
// Content is then validated: unique CFR keys and names, the #51 controlled-name rules, and plain string lists.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { evaluateGates } from "./catalogGates.js";
import { diffCatalogs } from "./catalogDiff.js";
import { validateControlledNames } from "./dea.js";

export const CATALOG_MANIFEST = "catalog-manifest.json";
export const CATALOG_ARTIFACTS = Object.freeze(["fda-approved-drugs.json", "dea-controlled-names.json", "extra-label-drugs.json", "name-detection-exclusions.json"]);
export const OPTIONAL_ARTIFACTS = Object.freeze(["catalog-diff.json"]);
const LOADABLE = [...CATALOG_ARTIFACTS, ...OPTIONAL_ARTIFACTS];
export const CATALOG_VERSION = /^\d{4}-(0[1-9]|1[0-2])$/;

// code is a stable token for CLI output and tests; artifact names the file. Messages never carry file contents.
export class CatalogArtifactError extends Error {
  constructor(code, { artifact = null, message } = {}) {
    super(message ?? `Catalog artefacts refused (${code}${artifact ? ` ${artifact}` : ""})`);
    this.name = "CatalogArtifactError";
    this.code = code;
    this.artifact = artifact;
    this.status = 422;
  }
}
const refuse = (code, artifact) => { throw new CatalogArtifactError(code, { artifact }); };

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const artifactEntries = (files) => Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
  .map(([name, bytes]) => [name, { sha256: sha256(bytes), bytes: bytes.length }]));
export const compareCatalogVersions = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // YYYY-MM sorts as text

function parse(bytes, artifact) {
  try { return JSON.parse(Buffer.from(bytes).toString("utf8")); } catch { return refuse("invalid_content", artifact); }
}
const strings = (value, artifact) => {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) refuse("invalid_content", artifact);
  if (new Set(value.map((item) => item.trim().toLowerCase())).size !== value.length) refuse("invalid_content", artifact);
  return value;
};

function validateCatalog(catalog) {
  const artifact = "fda-approved-drugs.json";
  if (!catalog || typeof catalog !== "object" || !Array.isArray(catalog.drugs) || catalog.drugs.length === 0) refuse("invalid_content", artifact);
  if (catalog.drugCount !== catalog.drugs.length) refuse("invalid_content", artifact);
  const keys = new Set();
  for (const drug of catalog.drugs) {
    if (!drug || typeof drug.cfr !== "string" || !drug.cfr.trim() || typeof drug.name !== "string" || typeof drug.text !== "string" || !Array.isArray(drug.species)) {
      refuse("invalid_content", artifact);
    }
    const key = drug.cfr.trim().toLowerCase();
    if (keys.has(key)) refuse("invalid_content", artifact);
    keys.add(key);
  }
  return catalog;
}

// Pure: manifest bytes + { name: bytes } -> a verified candidate. Throws CatalogArtifactError.
export function verifyCatalogArtifacts({ manifestBytes, files }) {
  let manifest;
  try { manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")); } catch { refuse("invalid_manifest"); }
  if (!manifest || manifest.schemaVersion !== 1 || typeof manifest.catalogVersion !== "string" || !CATALOG_VERSION.test(manifest.catalogVersion)
    || !manifest.sources || typeof manifest.sources !== "object" || !manifest.artifacts || typeof manifest.artifacts !== "object" || Array.isArray(manifest.artifacts)) {
    refuse("invalid_manifest");
  }
  for (const name of Object.keys(manifest.artifacts)) if (!LOADABLE.includes(name)) refuse("invalid_manifest", name);
  for (const name of CATALOG_ARTIFACTS) if (!manifest.artifacts[name]) refuse("invalid_manifest", name);
  for (const name of LOADABLE) {
    const listed = manifest.artifacts[name];
    const bytes = files[name];
    if (!listed && bytes !== undefined) refuse("artifact_unlisted", name);
    if (!listed) continue;
    if (bytes === undefined) refuse("artifact_missing", name);
    if (typeof listed.sha256 !== "string" || listed.sha256 !== sha256(bytes) || listed.bytes !== bytes.length) refuse("artifact_mismatch", name);
  }
  const catalog = validateCatalog(parse(files["fda-approved-drugs.json"], "fda-approved-drugs.json"));
  const controlledNames = parse(files["dea-controlled-names.json"], "dea-controlled-names.json");
  try { validateControlledNames(controlledNames); } catch { refuse("invalid_content", "dea-controlled-names.json"); }
  const extraLabel = strings(parse(files["extra-label-drugs.json"], "extra-label-drugs.json"), "extra-label-drugs.json");
  const exclusions = strings(parse(files["name-detection-exclusions.json"], "name-detection-exclusions.json"), "name-detection-exclusions.json");
  let diff = null;
  if (files["catalog-diff.json"] !== undefined) {
    diff = parse(files["catalog-diff.json"], "catalog-diff.json");
    if (!diff || diff.catalogVersion !== manifest.catalogVersion) refuse("invalid_content", "catalog-diff.json");
  }
  return {
    catalogVersion: manifest.catalogVersion,
    manifestHash: sha256(manifestBytes),
    manifest,
    artifacts: manifest.artifacts,
    content: { catalog, controlledNames, extraLabel, exclusions, diff },
  };
}

// Reads a reviewed artefact directory. Only the manifest and the loadable artefact names are opened.
export async function readCatalogArtifacts(dir) {
  let manifestBytes;
  try { manifestBytes = await readFile(path.join(dir, CATALOG_MANIFEST)); } catch { refuse("missing_manifest"); }
  const files = {};
  for (const name of LOADABLE) {
    try { files[name] = await readFile(path.join(dir, name)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return verifyCatalogArtifacts({ manifestBytes, files });
}

// #101 at activation: the gates that can be computed from the database's active version and the candidate alone
// (build-time source cross-checks stay in the refresh PR). The first version has nothing to compare against.
export const DATABASE_GATES = Object.freeze(["large-removal", "count-floor"]);
export function databaseGates({ active, candidate, minDrugs = 500, maxRemovalPercent = 5 }) {
  if (!active) return { pass: true, gates: [] };
  const result = evaluateGates(diffCatalogs(active, candidate), { minDrugs, maxRemovalPercent });
  const gates = result.gates.filter((gate) => DATABASE_GATES.includes(gate.id));
  return { pass: gates.every((gate) => !gate.tripped), gates };
}
