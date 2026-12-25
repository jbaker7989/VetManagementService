// #138 synthetic catalog artefacts: a tiny, clearly fake catalog with a manifest whose `artifacts` hashes match.
// No real FDA, DEA or Canadian data; the drug names are synthetic labels and the citations only follow the format.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 1)}\n`);

export function syntheticDrugs(catalogVersion, count = 3) {
  return Array.from({ length: count }, (_, i) => ({
    cfr: `21 CFR 520.${9000 + i}`, part: 520, route: "oral", name: `Synthetic Drug ${catalogVersion} ${String.fromCharCode(65 + (i % 26))}${i}`,
    species: ["dog"], prescriptionOnly: true, text: `(a) Synthetic fixture section ${i} for ${catalogVersion}.`, status: "approved",
    withdrawal: null, sources: ["ecfr"], deaSchedule: null, applications: [], notices: [],
  }));
}

export function syntheticCatalogFiles({
  catalogVersion = "2027-01", asOf = "2027-01-05", drugCount, drugs: suppliedDrugs, duplicateCfr = false, badControlled = false,
  duplicateExtraLabel = false, exclusions = ["glucose"], diff, count = 3, tamperAfterManifest = null,
} = {}) {
  let drugs = suppliedDrugs ?? syntheticDrugs(catalogVersion, count);
  if (duplicateCfr) drugs = [...drugs, { ...drugs[0] }];
  const catalog = { source: "Synthetic fixture (not FDA data)", sourceUrl: "https://example.invalid/synthetic", asOf, drugCount: drugCount ?? drugs.length, drugs };
  const controlled = {
    schemaVersion: 1, description: "Synthetic controlled-name fixture", source: "synthetic",
    names: badControlled ? [{ name: "synthozine", schedule: "IX", citation: "nowhere", kind: "generic" }] : [
      { name: "synthozine", schedule: "III", citation: "21 CFR 1308.13(c)(1)", kind: "generic" },
      { name: "fixtamol", schedule: "IV", citation: "21 CFR 1308.14(b)(1)", kind: "brand" },
    ],
  };
  const files = {
    "fda-approved-drugs.json": json(catalog),
    "dea-controlled-names.json": json(controlled),
    "extra-label-drugs.json": json(duplicateExtraLabel ? ["gabapentin", "gabapentin"] : ["gabapentin"]),
    "name-detection-exclusions.json": json(exclusions),
    ...(diff ? { "catalog-diff.json": json(diff) } : {}),
  };
  const artifacts = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, { sha256: sha(bytes), bytes: bytes.length }]));
  const manifest = {
    schemaVersion: 1, catalogVersion, builtAt: `${asOf}T00:00:00.000Z`,
    sources: { ecfr: { asOf, recordCount: drugs.length, note: "synthetic fixture" }, greenBook: { status: "disabled", reason: "synthetic fixture" } },
    artifacts,
  };
  if (tamperAfterManifest) files[tamperAfterManifest] = Buffer.concat([files[tamperAfterManifest], Buffer.from(" ")]);
  return { manifestBytes: json(manifest), files, manifest };
}

export async function writeSyntheticCatalog(dir, options) {
  const { manifestBytes, files } = syntheticCatalogFiles(options);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "catalog-manifest.json"), manifestBytes);
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(dir, name), bytes);
  return dir;
}
