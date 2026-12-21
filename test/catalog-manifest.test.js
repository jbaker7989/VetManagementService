import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { validateRecommendation, recommendationSchema } from "../lib/rx/recommendation.js";

test("integration: missing disk manifest fails clearly; adjacent manifest exposes source dates", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "manifest-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const catalogPath = path.join(dir, "catalog.json");
  await writeFile(catalogPath, JSON.stringify({ drugs: [] }));
  assert.throws(() => createDrugCatalog({ catalogPath }), { message: `FDA drug catalog manifest is missing (expected ${path.join(dir, "catalog-manifest.json")})` });
  await writeFile(path.join(dir, "catalog-manifest.json"), JSON.stringify({ schemaVersion: 1, catalogVersion: "2026-12", sources: { ecfr: { asOf: "2026-12-17" } } }));
  const catalog = createDrugCatalog({ catalogPath });
  assert.equal(catalog.catalogVersion, "2026-12");
  assert.deepEqual(catalog.sourceAsOf, { ecfr: "2026-12-17" });
});
test("integration: withdrawn records stay addressable but are excluded from search and validation", () => {
  const drug = { cfr: "21 CFR 520.1", name: "Example", species: ["dog"], route: "oral", prescriptionOnly: true, text: "Amount. 1 mg daily. Pain.", status: "withdrawn", withdrawal: { date: "2026-12-18", citation: "notice", url: "https://example.test" }, sources: ["ecfr"] };
  const catalog = createDrugCatalog({ catalog: { asOf: "2026-12-17", drugs: [drug] } });
  assert.deepEqual(catalog.search({ query: "Example" }).results, []);
  assert.equal(catalog.get(drug.cfr).status, "withdrawn");
  const result = validateRecommendation({ catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: false, noApprovedOptionReason: null,
    options: [{ cfr: drug.cfr, name: drug.name, route: drug.route, species: drug.species, rxOnly: true, labelAmountQuote: "1 mg daily.", indicationsQuote: "Pain.", cautions: [] }], questions: [], rejectedCount: 0 }, { catalog, species: "dog" });
  assert.deepEqual(result.rejected, [{ index: 0, cfr: drug.cfr, reason: "drug is withdrawn" }]);
  assert.equal(result.recommendation.catalogVersion, "2026-12");
});
test("migration: every bundled record has status/provenance and no invented raw inputs", async () => {
  const catalog = createDrugCatalog();
  assert.equal(catalog.catalogVersion, "2026-12");
  assert.deepEqual(catalog.sourceAsOf, { ecfr: "2026-12-17", dea: "2026-12-17" });
  assert.equal(catalog.size, 589);
  const data = JSON.parse(await readFile(new URL("../agent-home/rx/fda-approved-drugs.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-home/rx/catalog-manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.sources.ecfr.inputs, []);
  assert.match(manifest.sources.ecfr.note, /migrated/);
  for (const drug of data.drugs) {
    assert.equal(drug.status, "approved"); assert.equal(drug.withdrawal, null); assert.deepEqual(drug.sources, ["ecfr"]);
  }
});
test("unit: published recommendation schema accepts a code-derived catalog version without requiring it from recordings", () => {
  const catalog = createDrugCatalog();
  const raw = { catalogAsOf: catalog.asOf, species: "dog", noApprovedOption: true, noApprovedOptionReason: "None", options: [], questions: [], rejectedCount: 0 };
  assert.equal(recommendationSchema.safeParse(raw).success, true);
  const result = validateRecommendation(raw, { catalog, species: "dog" });
  assert.equal(recommendationSchema.safeParse(result.recommendation).success, true);
  assert.equal(result.recommendation.catalogVersion, catalog.catalogVersion);
});
