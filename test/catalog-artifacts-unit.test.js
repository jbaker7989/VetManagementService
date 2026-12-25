// #138 DB-05 unit: reviewed catalog artefact verification in isolation (pure functions over bytes). Synthetic
// fixture catalogs only; the bundled artefacts are checked read-only for their manifest hashes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  CATALOG_ARTIFACTS, CatalogArtifactError, artifactEntries, compareCatalogVersions, databaseGates, verifyCatalogArtifacts,
} from "../lib/rx/catalogArtifacts.js";
import { syntheticCatalogFiles } from "./helpers/catalogFixture.js";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const refused = (work, code, artifact) => assert.throws(work, (error) => error instanceof CatalogArtifactError && error.code === code
  && (artifact === undefined || error.artifact === artifact));

test("unit AC6: a manifest whose artefact hashes match is accepted with its version, manifest hash and parsed content", () => {
  const { manifestBytes, files } = syntheticCatalogFiles({ catalogVersion: "2027-01" });
  const candidate = verifyCatalogArtifacts({ manifestBytes, files });
  assert.equal(candidate.catalogVersion, "2027-01");
  assert.equal(candidate.manifestHash, sha(manifestBytes));
  assert.deepEqual(Object.keys(candidate.artifacts).sort(), [...CATALOG_ARTIFACTS].sort());
  assert.equal(candidate.content.catalog.drugs.length, 3);
  assert.deepEqual(candidate.content.extraLabel, ["gabapentin"]);
  assert.deepEqual(candidate.content.exclusions, ["glucose"]);
  assert.equal(candidate.content.controlledNames.names.length, 2);
  assert.equal(candidate.content.diff, null);
});

test("unit AC6: a tampered, missing, unlisted or undeclared artefact is refused before anything is written", () => {
  const good = syntheticCatalogFiles({ catalogVersion: "2027-01" });
  const tampered = { ...good.files, "extra-label-drugs.json": Buffer.from('["gabapentin","ketamine"]') };
  refused(() => verifyCatalogArtifacts({ manifestBytes: good.manifestBytes, files: tampered }), "artifact_mismatch", "extra-label-drugs.json");
  const { "name-detection-exclusions.json": _omitted, ...missing } = good.files;
  refused(() => verifyCatalogArtifacts({ manifestBytes: good.manifestBytes, files: missing }), "artifact_missing", "name-detection-exclusions.json");
  refused(() => verifyCatalogArtifacts({ manifestBytes: good.manifestBytes, files: { ...good.files, "catalog-diff.json": Buffer.from("{}") } }),
    "artifact_unlisted", "catalog-diff.json");
  const manifest = JSON.parse(good.manifestBytes);
  delete manifest.artifacts;
  refused(() => verifyCatalogArtifacts({ manifestBytes: Buffer.from(JSON.stringify(manifest)), files: good.files }), "invalid_manifest");
  refused(() => verifyCatalogArtifacts({ manifestBytes: Buffer.from("{oops"), files: good.files }), "invalid_manifest");
  const badVersion = { ...JSON.parse(good.manifestBytes), catalogVersion: "Dec 2026" };
  refused(() => verifyCatalogArtifacts({ manifestBytes: Buffer.from(JSON.stringify(badVersion)), files: good.files }), "invalid_manifest");
});

test("unit AC5: artefact content is validated (unique CFR keys and names, the #51 controlled-name rules, string lists)", () => {
  const cases = [
    [{ duplicateCfr: true }, "fda-approved-drugs.json"],
    [{ badControlled: true }, "dea-controlled-names.json"],
    [{ duplicateExtraLabel: true }, "extra-label-drugs.json"],
    [{ exclusions: [42] }, "name-detection-exclusions.json"],
    [{ drugCount: 99 }, "fda-approved-drugs.json"],
  ];
  for (const [options, artifact] of cases) {
    const { manifestBytes, files } = syntheticCatalogFiles({ catalogVersion: "2027-01", ...options });
    refused(() => verifyCatalogArtifacts({ manifestBytes, files }), "invalid_content", artifact);
  }
  // A diff for a different version is not this version's reviewed diff.
  const wrongDiff = syntheticCatalogFiles({ catalogVersion: "2027-01", diff: { catalogVersion: "2026-12", added: [], removed: [], withdrawn: [], changed: [] } });
  refused(() => verifyCatalogArtifacts(wrongDiff), "invalid_content", "catalog-diff.json");
  const rightDiff = syntheticCatalogFiles({ catalogVersion: "2027-01", diff: { catalogVersion: "2027-01", added: [], removed: [], withdrawn: [], changed: [] } });
  assert.equal(verifyCatalogArtifacts(rightDiff).content.diff.catalogVersion, "2027-01");
});

test("unit AC8 (#101): the database-relative gates compare a candidate with the active version only", () => {
  const drugs = (n, prefix = "21 CFR 520.") => Array.from({ length: n }, (_, i) => ({ cfr: `${prefix}${i + 1}`, name: `Drug ${i}`, status: "approved" }));
  const active = { drugs: drugs(100) };
  assert.equal(databaseGates({ active: null, candidate: { drugs: drugs(3) }, minDrugs: 1 }).pass, true, "the first version has nothing to compare");
  const pass = databaseGates({ active, candidate: { drugs: drugs(98) }, minDrugs: 50, maxRemovalPercent: 5 });
  assert.equal(pass.pass, true);
  assert.deepEqual(pass.gates.map((gate) => gate.id), ["large-removal", "count-floor"]);
  const removal = databaseGates({ active, candidate: { drugs: drugs(80) }, minDrugs: 50, maxRemovalPercent: 5 });
  assert.equal(removal.pass, false);
  assert.equal(removal.gates.find((gate) => gate.id === "large-removal").tripped, true);
  const floor = databaseGates({ active, candidate: { drugs: drugs(100) }, minDrugs: 500 });
  assert.equal(floor.gates.find((gate) => gate.id === "count-floor").tripped, true);
});

test("unit: catalog versions order by year and month; artefact entries record SHA-256 and size", () => {
  assert.deepEqual(["2027-01", "2026-12", "2026-02"].sort(compareCatalogVersions), ["2026-02", "2026-12", "2027-01"]);
  assert.deepEqual(artifactEntries({ "a.json": Buffer.from("abc") }), { "a.json": { sha256: sha(Buffer.from("abc")), bytes: 3 } });
});

test("unit AC6: the bundled reviewed artefacts match their manifest (no data change in this story)", async () => {
  const dir = new URL("../agent-home/rx/", import.meta.url);
  const manifestBytes = await readFile(new URL("catalog-manifest.json", dir));
  const manifest = JSON.parse(manifestBytes);
  const files = Object.fromEntries(await Promise.all(Object.keys(manifest.artifacts).map(async (name) => [name, await readFile(new URL(name, dir))])));
  const candidate = verifyCatalogArtifacts({ manifestBytes, files });
  assert.equal(candidate.catalogVersion, manifest.catalogVersion);
  assert.equal(candidate.content.catalog.drugs.length, candidate.content.catalog.drugCount);
  // Source statuses are carried as reviewed: no new source is claimed.
  assert.equal(candidate.manifest.sources.greenBook.status, "disabled");
  assert.equal(candidate.manifest.sources.safetyNotices.status, "disabled");
});
