#!/usr/bin/env node
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { importFdaDrugs } from "./import-fda-drugs.js";
import { diffCatalogs, renderCatalogDiff } from "../lib/rx/catalogDiff.js";
import { parseDeaSchedules, annotateDea } from "../lib/rx/dea.js";

const DEFAULT_OUTPUT = fileURLToPath(new URL("../agent-home/rx/", import.meta.url));
const json = (value) => JSON.stringify(value, null, 1) + "\n";
async function optionalRead(file) {
  try { return await fs.readFile(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

// All source work finishes before staging. Each rename is atomic; publication errors roll back
// previously published files. This is not a cross-file transaction for concurrent readers/crashes.
export async function buildCatalog({ outputDir = DEFAULT_OUTPUT, from, date, now = () => new Date(),
  sources, dea = {}, deaOnly = false,
  writeStaged = fs.writeFile,
} = {}) {
  const fetchDea = !sources && !from && !deaOnly && !dea.xml && !dea.from;
  let existingManifest;
  if (deaOnly) {
    const existing = JSON.parse(await fs.readFile(path.join(outputDir, "fda-approved-drugs.json"), "utf8"));
    existingManifest = JSON.parse(await fs.readFile(path.join(outputDir, "catalog-manifest.json"), "utf8"));
    sources = [{ name: "ecfr", floor: 100, run: async () => ({ catalog: existing, provenance: existingManifest.sources.ecfr }) }];
  }
  sources ??= [{ name: "ecfr", floor: 100, run: () => importFdaDrugs({ from, date, now }) }];
  const results = [];
  for (const source of sources) {
    try {
      const result = await source.run();
      if (!Array.isArray(result.catalog?.drugs)) throw Error("missing drugs list");
      if (result.catalog.drugs.length < source.floor) throw Error(`parsed ${result.catalog.drugs.length} records below floor ${source.floor}`);
      if (!result.provenance?.asOf || !Array.isArray(result.provenance.inputs)) throw Error("missing provenance");
      results.push({ ...result, name: source.name });
    } catch (error) { throw new Error(`${source.name}: ${error.message}`, { cause: error }); }
  }
  if (!results.length) throw Error("No catalog sources configured");
  const merged = new Map();
  for (const source of results) for (const drug of source.catalog.drugs) {
    const previous = merged.get(drug.cfr);
    merged.set(drug.cfr, { ...previous, ...drug,
      status: drug.status ?? previous?.status ?? "approved", withdrawal: drug.withdrawal ?? previous?.withdrawal ?? null,
      sources: [...new Set([...(previous?.sources ?? []), ...(drug.sources ?? []), source.name])],
    });
  }
  let catalog = { ...results[0].catalog, drugCount: merged.size, drugs: [...merged.values()] };
  let deaProvenance;
  try {
    const asOf = dea.asOf ?? (fetchDea ? catalog.asOf : "2026-12-17");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw Error('DEA source needs an as-of date YYYY-MM-DD');
    const url = `https://www.ecfr.gov/api/versioner/v1/full/${asOf}/title-21.xml?part=1308`;
    let raw = dea.xml;
    if (!raw && fetchDea) {
      const response = await fetch(url, { headers: { "Accept-Encoding": "gzip" } });
      if (!response.ok) throw Error(`part1308 request failed: HTTP ${response.status}`);
      raw = await response.text();
    }
    raw ??= await fs.readFile(dea.from ?? new URL("../test/fixtures/dea-part1308.xml", import.meta.url), "utf8");
    const overrideBytes = dea.overrides ? json(dea.overrides) : await fs.readFile(new URL("../agent-home/rx/dea-overrides.json", import.meta.url));
    const overrides = dea.overrides ?? JSON.parse(overrideBytes).overrides;
    const schedules = parseDeaSchedules(raw);
    catalog = annotateDea(catalog, { schedules, overrides });
    deaProvenance = { asOf, fetchedAt: fetchDea ? now().toISOString() : null, url,
      inputs: [{ name: "part1308.xml", sha256: createHash("sha256").update(raw).digest("hex") },
        { name: "dea-overrides.json", sha256: createHash("sha256").update(overrideBytes).digest("hex") }],
      recordCount: Object.values(schedules).reduce((n, names) => n + names.length, 0) };
  } catch (error) { throw new Error(`dea: ${error.message}`, { cause: error }); }
  const catalogVersion = catalog.asOf.slice(0, 7);
  const manifest = { schemaVersion: 1, catalogVersion, builtAt: now().toISOString(),
    sources: { ...(existingManifest?.sources ?? {}), ...Object.fromEntries(results.map(({ name, provenance, catalog }) => [name, { ...provenance, recordCount: catalog.drugs.length }])), dea: deaProvenance } };
  const oldBytes = await optionalRead(path.join(outputDir, "fda-approved-drugs.json"));
  const diff = diffCatalogs(oldBytes ? JSON.parse(oldBytes.toString("utf8")) : { drugs: [] }, catalog);
  const outputs = { "fda-approved-drugs.json": json(catalog), "catalog-manifest.json": json(manifest),
    "catalog-diff.json": json(diff), "catalog-diff.md": renderCatalogDiff(diff) };
  await fs.mkdir(outputDir, { recursive: true });
  const stage = await fs.mkdtemp(path.join(outputDir, ".catalog-stage-"));
  const originals = new Map(), published = [];
  try {
    for (const [name, content] of Object.entries(outputs)) {
      originals.set(name, await optionalRead(path.join(outputDir, name)));
      await writeStaged(path.join(stage, name), content);
    }
    for (const name of Object.keys(outputs)) {
      await fs.rename(path.join(stage, name), path.join(outputDir, name));
      published.push(name);
    }
  } catch (error) {
    for (const name of published.reverse()) {
      const original = originals.get(name), target = path.join(outputDir, name);
      if (original === null) await fs.rm(target, { force: true });
      else {
        const restore = path.join(stage, `restore-${randomUUID()}`);
        await fs.writeFile(restore, original); await fs.rename(restore, target);
      }
    }
    throw error;
  } finally { await fs.rm(stage, { recursive: true, force: true }); }
  return { catalog, manifest, diff };
}

export async function buildCatalogCli(args = process.argv.slice(2)) {
  const options = {};
  const flags = { "--date": "date", "--as-of": "date", "--from": "from", "--out": "outputDir", "--dea-from": "deaFrom" };
  for (let index = 0; index < args.length;) {
    if (args[index] === "--dea-only") { options.deaOnly = true; index++; continue; }
    const flag = args[index], value = args[index + 1];
    if (!flags[flag] || !value || value.startsWith("--")) throw Error("Usage: build-catalog.js [--date YYYY-MM-DD] [--from dir --as-of YYYY-MM-DD] [--dea-only] [--dea-from xml --date YYYY-MM-DD] [--out dir]");
    options[flags[flag]] = value;
    index += 2;
  }
  if (options.deaFrom) { options.dea = { from: options.deaFrom, asOf: options.date }; delete options.deaFrom; }
  const result = await buildCatalog(options);
  console.log(`Built ${result.catalog.drugCount} drug sections; catalog ${result.manifest.catalogVersion}`);
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  buildCatalogCli().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
