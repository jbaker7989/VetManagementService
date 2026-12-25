// Read-only access to the bundled FDA approved-animal-drug catalog (agent-home/rx/fda-approved-drugs.json,
// built by scripts/import-fda-drugs.js). The Rx agent's tools are the only callers; nothing here writes.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { speciesIn } from "./ecfrParser.js";
import { perVersion } from "./activeCatalog.js";

const DEFAULT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "agent-home", "rx", "fda-approved-drugs.json");
export const MAX_SEARCH_RESULTS = 10;
export const SEARCH_TEXT_CHARS = 1500;

const STOP_WORDS = new Set(["a", "an", "and", "the", "of", "for", "in", "on", "with", "to", "or", "by", "is", "drug", "drugs"]);
const tokens = (text) => text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP_WORDS.has(t));

// #138: the catalog every runtime reader shares: the active database version when installed (lib/rx/activeCatalog.js),
// else the reviewed files. Rebuilt only when the active version changes.
export const currentDrugCatalog = perVersion((bundle) => (bundle
  ? createDrugCatalog({ catalog: bundle.catalog, manifest: bundle.manifest })
  : createDrugCatalog()));

export function createDrugCatalog({ catalogPath = DEFAULT_PATH, catalog, manifest } = {}) {
  const data = catalog ?? JSON.parse(readFileSync(catalogPath, "utf8"));
  if (!manifest && !catalog) {
    const manifestPath = path.join(path.dirname(catalogPath), "catalog-manifest.json");
    try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); }
    catch (error) {
      if (error.code === "ENOENT") throw new Error(`FDA drug catalog manifest is missing (expected ${manifestPath})`);
      throw error;
    }
  }
  manifest ??= { catalogVersion: data.asOf?.slice(0, 7), sources: { ecfr: { asOf: data.asOf } } };
  if (!Array.isArray(data?.drugs)) throw new Error("FDA drug catalog is missing its drugs list");
  const drugs = data.drugs.map((drug) => ({
    ...drug,
    applications: drug.applications ?? [],
    notices: drug.notices ?? [],
    deaSchedule: drug.deaSchedule ?? null,
    nameTokens: new Set(tokens(drug.name)),
    textLower: drug.text.toLowerCase(),
  }));
  const byCfr = new Map(drugs.map((drug) => [drug.cfr.toLowerCase(), drug]));
  const view = ({ nameTokens: _n, textLower: _t, ...drug }, full) => (full || drug.text.length <= SEARCH_TEXT_CHARS
    ? drug
    : { ...drug, text: `${drug.text.slice(0, SEARCH_TEXT_CHARS)} … [truncated; call get_approved_drug with this cfr for the full section]` });

  return {
    source: data.source,
    asOf: data.asOf,
    catalogVersion: manifest.catalogVersion,
    sourceAsOf: Object.fromEntries(Object.entries(manifest.sources).map(([name, source]) => [name, source.asOf])),
    size: drugs.length,

    // Complete detection metadata, including withdrawn sections. No mutable catalog references escape.
    names() {
      return Object.freeze(drugs.map((drug) => Object.freeze({
        name: drug.name,
        activeIngredients: Object.freeze([...(drug.activeIngredients ?? drug.ingredients ?? [])]),
      })));
    },

    // Ranks sections by query words in the drug name (strong) and in the regulation text (weak),
    // restricted to sections whose conditions of use name the species, when one is given.
    search({ query = "", species, limit = MAX_SEARCH_RESULTS } = {}) {
      const words = tokens(String(query));
      const wanted = species ? speciesIn(String(species)) : [];
      if (species && wanted.length === 0) return { species: String(species), unsupportedSpecies: true, results: [] };
      const cap = Math.min(Math.max(1, Number(limit) || MAX_SEARCH_RESULTS), MAX_SEARCH_RESULTS);
      const scored = [];
      for (const drug of drugs) {
        if (drug.status === "withdrawn") continue;
        if (wanted.length && !wanted.some((s) => drug.species.includes(s))) continue;
        let score = 0;
        for (const word of words) {
          if (drug.nameTokens.has(word)) score += 10;
          else if ([...drug.nameTokens].some((t) => t.startsWith(word))) score += 6;
          if (drug.textLower.includes(word)) score += 1;
        }
        if (words.length === 0 || score > 0) scored.push({ drug, score });
      }
      scored.sort((a, b) => b.score - a.score || a.drug.cfr.localeCompare(b.drug.cfr, "en", { numeric: true }));
      return {
        species: wanted[0] ?? null,
        totalMatches: scored.length,
        results: scored.slice(0, cap).map(({ drug }) => view(drug, false)),
      };
    },

    get(cfr) {
      const key = String(cfr ?? "").trim().toLowerCase().replace(/^(21\s*cfr\s*)?§?\s*/, "21 cfr ");
      const drug = byCfr.get(key);
      return drug ? view(drug, true) : null;
    },
  };
}
