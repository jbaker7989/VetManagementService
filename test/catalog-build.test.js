import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { buildCatalog } from "../scripts/build-catalog.js";
import { importFdaDrugs } from "../scripts/import-fda-drugs.js";
import { PARTS } from "../lib/rx/ecfrParser.js";

const files = ["fda-approved-drugs.json", "catalog-manifest.json", "catalog-diff.json", "catalog-diff.md"];
const drug = { cfr: "21 CFR 520.1", name: "Example", route: "oral", species: ["dog"], prescriptionOnly: false, text: "Amount. 1 mg." };
const source = async () => ({ catalog: { asOf: "2026-12-17", sourceUrl: "https://example.test", drugs: [drug] }, provenance: { asOf: "2026-12-17", fetchedAt: "2026-12-20T00:00:00Z", url: "https://example.test", inputs: [] } });
async function temp(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "catalog-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test("integration: a later source failure or floor failure changes no existing bytes", async (t) => {
  const outputDir = await temp(t);
  for (const file of files) await writeFile(path.join(outputDir, file), file === files[0] ? JSON.stringify({ drugs: [drug] }) : `old ${file}`);
  const before = await Promise.all(files.map((f) => readFile(path.join(outputDir, f))));
  for (const sources of [
    [{ name: "ecfr", floor: 1, run: source }, { name: "labels", floor: 1, run: async () => { throw Error("offline"); } }],
    [{ name: "ecfr", floor: 2, run: source }],
  ]) {
    await assert.rejects(buildCatalog({ outputDir, sources }), /labels: offline|ecfr:.*floor/);
    assert.deepEqual(await Promise.all(files.map((f) => readFile(path.join(outputDir, f)))), before);
    assert.deepEqual((await readdir(outputDir)).sort(), [...files].sort());
  }
});
test("integration: a successful build publishes catalog, provenance and both diffs", async (t) => {
  const outputDir = await temp(t);
  await buildCatalog({ outputDir, sources: [{ name: "ecfr", floor: 1, run: source }], now: () => new Date("2026-12-20T00:00:00Z") });
  const read = async (f) => JSON.parse(await readFile(path.join(outputDir, f), "utf8"));
  assert.equal((await read(files[1])).catalogVersion, "2026-12");
  assert.equal((await read(files[1])).sources.ecfr.recordCount, 1);
  assert.deepEqual((await read(files[0])).drugs[0], { ...drug, applications: [], withdrawnApplications: [], notices: [], deaSchedule: null, status: "approved", withdrawal: null, sources: ["ecfr"] });
  assert.deepEqual((await read(files[2])).added, [drug.cfr]);
  assert.match(await readFile(path.join(outputDir, files[3]), "utf8"), /520.1/);
});
test("integration: staging failure changes no published files", async (t) => {
  const outputDir = await temp(t);
  await writeFile(path.join(outputDir, files[0]), JSON.stringify({ drugs: [drug] }));
  const before = await readFile(path.join(outputDir, files[0]));
  await assert.rejects(buildCatalog({ outputDir, sources: [{ name: "ecfr", floor: 1, run: source }], writeStaged: async () => { throw Error("disk full"); } }), /disk full/);
  assert.deepEqual(await readFile(path.join(outputDir, files[0])), before);
});
test("integration: failure after the first publication restores every previous output", async (t) => {
  const outputDir = await temp(t);
  for (const file of files) await writeFile(path.join(outputDir, file), file === files[0] ? JSON.stringify({ drugs: [drug] }) : `old ${file}`);
  await writeFile(path.join(outputDir, files[1]), JSON.stringify({catalogVersion:'2026-11',sources:{}}));
  await writeFile(path.join(outputDir, files[2]), JSON.stringify({}));
  const before = await Promise.all(files.map((file) => readFile(path.join(outputDir, file))));
  const rename = fs.rename;
  let calls = 0;
  t.mock.method(fs, "rename", async (...args) => {
    if (++calls === 2) throw Error("publication failed");
    return rename(...args);
  });
  await assert.rejects(buildCatalog({ outputDir, sources: [{ name: "ecfr", floor: 1, run: source }] }), /publication failed/);
  assert.deepEqual(await Promise.all(files.map((file) => readFile(path.join(outputDir, file)))), before);
  assert.deepEqual((await readdir(outputDir)).sort(), [...files].sort());
});
async function xmlInputs(dir) {
  for (const part of PARTS) {
    const sections = Array.from({ length: 21 }, (_, i) => `<DIV8 N="${part}.${i}" TYPE="SECTION"><HEAD>§ ${part}.${i} Example.</HEAD><P>Conditions of use in dogs. Amount. 1 mg daily.</P></DIV8>`).join("");
    await writeFile(path.join(dir, `part${part}.xml`), `<DIV5 N="${part}">${sections}</DIV5>`);
  }
}
test("integration: hashing tracks exact changed raw input bytes", async (t) => {
  const from = await temp(t); await xmlInputs(from);
  const first = await importFdaDrugs({ from, date: "2026-12-17" });
  const file = path.join(from, "part520.xml"); await writeFile(file, (await readFile(file, "utf8")) + "\n");
  const second = await importFdaDrugs({ from, date: "2026-12-17" });
  assert.notEqual(first.provenance.inputs[0].sha256, second.provenance.inputs[0].sha256);
  assert.deepEqual(first.provenance.inputs.slice(1), second.provenance.inputs.slice(1));
});
test("end-to-end: local build and diff CLIs produce loadable versioned artifacts without network", async (t) => {
  const from = await temp(t), outputDir = await temp(t), diffDir = await temp(t); await xmlInputs(from);
  execFileSync(process.execPath, ["scripts/build-catalog.js", "--from", from, "--date", "2026-12-17", "--out", outputDir]);
  const catalogPath = path.join(outputDir, files[0]);
  const { createDrugCatalog } = await import("../lib/rx/drugCatalog.js");
  assert.equal(createDrugCatalog({ catalogPath }).size, 105);
  assert.equal(createDrugCatalog({ catalogPath }).catalogVersion, "2026-12");
  execFileSync(process.execPath, ["scripts/import-fda-drugs.js", "--from", from, "--as-of", "2026-12-17", "--out", outputDir]);
  assert.equal(createDrugCatalog({ catalogPath }).catalogVersion, "2026-12");
  execFileSync(process.execPath, ["scripts/catalog-diff.js", catalogPath, catalogPath, "--out", diffDir]);
  const diff = JSON.parse(await readFile(path.join(diffDir, files[2]), "utf8"));
  assert.equal(diff.totals.changed, 0);
  const before = await readFile(catalogPath);
  await writeFile(path.join(from, "part522.xml"), "invalid XML");
  assert.throws(() => execFileSync(process.execPath, ["scripts/build-catalog.js", "--from", from, "--date", "2026-12-17", "--out", outputDir], { stdio: "pipe" }), (error) => error.status === 1 && /ecfr:.*part522/.test(error.stderr.toString()));
  assert.deepEqual(await readFile(catalogPath), before);
});
