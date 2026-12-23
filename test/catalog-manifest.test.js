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
test("catalog: every bundled record has status/provenance and honest source inputs", async () => {
  const catalog = createDrugCatalog();
  const data = JSON.parse(await readFile(new URL("../agent-home/rx/fda-approved-drugs.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-home/rx/catalog-manifest.json", import.meta.url), "utf8"));
  assert.match(catalog.catalogVersion, /^\d{4}-(0[1-9]|1[0-2])$/);
  assert.equal(catalog.catalogVersion, manifest.catalogVersion);
  assert.equal(catalog.size, data.drugs.length);
  assert.ok(catalog.size >= 100);
  assert.equal(catalog.sourceAsOf.ecfr, data.asOf);
  for (const [name, source] of Object.entries(manifest.sources)) {
    assert.equal(catalog.sourceAsOf[name], source.asOf);
    if (source.status === "disabled") {
      assert.ok(["greenBook", "safetyNotices"].includes(name));
      if (name === "greenBook") assert.equal(source.reason, "source not verified (#97)");
      else assert.match(source.reason, /not rebuilt with live safety data/);
      assert.equal(source.asOf, undefined, "disabled sources must not invent an edition date");
      assert.equal(source.inputs, undefined, "disabled sources must not invent input provenance");
      continue;
    }
    assert.match(source.asOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(Array.isArray(source.inputs));
    if (source.note?.includes("migrated")) {
      assert.deepEqual(source.inputs, []);
    } else {
      assert.ok(source.inputs.length > 0, `${name} requires raw input provenance`);
      // fetchedAt is null when the build parsed a local copy (--from); the sha256 still pins those bytes.
      assert.ok(source.fetchedAt === null || Number.isFinite(Date.parse(source.fetchedAt)), `${name} fetch timestamp is invalid`);
      for (const input of source.inputs) assert.match(input.sha256, /^[a-f0-9]{64}$/);
    }
  }
  for (const drug of data.drugs) {
    assert.deepEqual(drug.applications, [], "bundled Green Book numbers remain unavailable until verified");
    assert.deepEqual(drug.notices, [], "bundled notices remain empty until a reviewed live build");
    assert.ok(["approved", "withdrawn"].includes(drug.status));
    if (drug.status === "approved") assert.equal(drug.withdrawal, null);
    else assert.ok(drug.withdrawal);
    assert.ok(drug.sources.length > 0);
    for (const source of drug.sources) assert.ok(manifest.sources[source], `unknown source ${source}`);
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
