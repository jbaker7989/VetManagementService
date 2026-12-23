import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCatalog } from "../scripts/build-catalog.js";
import { createDrugCatalog } from "../lib/rx/drugCatalog.js";
import { createVetTools } from "../lib/tools.js";
import { importFdaDrugs } from "../scripts/import-fda-drugs.js";

// All data are explicitly synthetic; FDA/eCFR network access is never needed.
const fixture = (suffix = ".csv") => fileURLToPath(new URL(`./fixtures/green-book-synthetic${suffix}`, import.meta.url));
const csv = await readFile(fixture(), "utf8");
const xml = await readFile(fixture("-labelers.xml"), "utf8");
const date = "2026-12-01";
const section = (n, name, status = "approved") => ({ cfr: `21 CFR 520.${n}`, name, status, species: ["dog"], text: `(a) Specifications. ${name}.\n(b) Sponsors. See No. 012345 in § 510.600.\n(c) Conditions of use in dogs.`, route: "oral" });
const catalog = { asOf: date, drugs: [section(1, "Alpha"), section(2, "Beta"), section(4, "Delta"), section(5, "Epsilon")] };
const source = { name: "ecfr", floor: 1, run: async () => ({ catalog, importer: { status: "ok", records: 4, unparseable: 0, unparseableThreshold: 0, skipped: [] }, provenance: { asOf: date, url: "https://www.ecfr.gov/", inputs: [] } }) };
async function temp(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "green-book-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const logic = () => import("../lib/rx/greenBook.js");
const importer = () => import("../scripts/importers/green-book.js");

test("unit: strict CSV parses quoted names and normalized application fields", async () => {
  const { parseGreenBook } = await logic();
  const parsed = parseGreenBook(csv);
  assert.equal(parsed.records.length, 4);
  assert.deepEqual(parsed.records[0], { applicationNumber: "141-001", type: "NADA", tradeName: "Synthetic, direct product", ingredients: ["Alpha"], sponsor: "Synthetic Sponsor Inc.", species: ["dog"], status: "approved", cfr: "520.1" });
  assert.equal(parsed.unparseable, 0);
});

test("unit: unknown/missing/duplicate headers and malformed rows fail closed", async () => {
  const { parseGreenBook } = await logic();
  for (const value of [await readFile(fixture("-unknown-header.csv"), "utf8"), csv.replace("Status,CFR", "Status,Status"), csv.replace("Status,CFR", "Status,CFR,Unexpected"), csv.replace("141-001", "bad-number"), csv.replace("NADA,", "MADA,"), csv.replace(",approved,", ",unknown,"), csv + '"unterminated', csv.replace(",dog,approved,520.1", ",dog,approved")]) {
    assert.throws(() => parseGreenBook(value), /header|column|row|application|type|status|CSV/i);
  }
});

test("unit: CFR has priority, ingredient plus sponsor code matches, unmatched rows survive", async () => {
  const { parseGreenBook, parseLabelerCodes, crossCheckGreenBook } = await logic();
  const result = crossCheckGreenBook(catalog, parseGreenBook(csv).records, { labelers: parseLabelerCodes(xml) });
  assert.deepEqual(result.catalog.drugs[0].applications, ["141-001"]);
  assert.deepEqual(result.catalog.drugs[1].applications, ["200-002"]);
  assert.equal(result.matched, 3);
  assert.equal(result.crossCheck.unmatchedGreenBook[0].applicationNumber, "141-003");
  assert.deepEqual(result.crossCheck.unmatchedCfr.map((d) => d.cfr), ["520.5"]);
  assert.equal(catalog.drugs[0].applications, undefined, "input must stay unchanged");
});

test("unit: no fuzzy name, partial ingredient, wrong sponsor, absent explicit CFR or incidental-code matching", async () => {
  const { parseGreenBook, parseLabelerCodes, crossCheckGreenBook } = await logic();
  const original = parseGreenBook(csv).records[1];
  for (const row of [{ ...original, ingredients: ["Bet"] }, { ...original, sponsor: "Other Synthetic Sponsor" }, { ...original, cfr: "520.999" }, { ...original, ingredients: ["Beta", "Alpha"] }]) {
    const result = crossCheckGreenBook(catalog, [row], { labelers: parseLabelerCodes(xml) });
    assert.equal(result.matched, 0);
    assert.equal(result.crossCheck.unmatchedGreenBook.length, 1);
  }
  const result = crossCheckGreenBook({ drugs: [{ ...section(2, "Beta"), text: "An incidental 012345 code without a sponsor clause." }] }, [original], { labelers: parseLabelerCodes(xml) });
  assert.equal(result.matched, 0);
  assert.throws(() => parseLabelerCodes("<DIV8 N=\"510.600\"><P>unparseable</P></DIV8>"), /labeler|sponsor/i);
});

test("unit: both status conflict directions disagree, retaining CFR status", async () => {
  const { parseGreenBook, parseLabelerCodes, crossCheckGreenBook } = await logic();
  const rows = parseGreenBook(csv).records;
  const result = crossCheckGreenBook({ drugs: [section(1, "Alpha", "withdrawn"), section(4, "Delta")] }, rows, { labelers: parseLabelerCodes(xml) });
  assert.deepEqual(result.sourceDisagreements.filter((d) => d.kind === "status-conflict").map((d) => d.cfr), ["520.1", "520.4"]);
  assert.equal(result.catalog.drugs[0].status, "withdrawn");
  assert.equal(result.catalog.drugs[1].status, "approved");
});

test("unit: only NEW one-source approvals disagree; historical unmatched rows remain reported", async () => {
  const { parseGreenBook, parseLabelerCodes, crossCheckGreenBook } = await logic();
  const rows = parseGreenBook(csv).records;
  const options = { labelers: parseLabelerCodes(xml), previousCatalog: catalog, previousCrossCheck: { unmatchedGreenBook: [rows[2]] } };
  const result = crossCheckGreenBook(catalog, rows, options);
  assert.deepEqual(result.sourceDisagreements.map((d) => d.kind), ["status-conflict"]);
  assert.equal(result.crossCheck.unmatchedGreenBook.length, 1);
  assert.equal(result.crossCheck.unmatchedCfr.length, 1);
  const first = crossCheckGreenBook(catalog, rows, { labelers: options.labelers });
  assert.equal(first.sourceDisagreements.filter((d) => d.kind === "new-green-book-only").length, 1);
  assert.equal(first.sourceDisagreements.filter((d) => d.kind === "new-cfr-only").length, 1);
});

test("unit: importer enforces the 80 percent floor including exact boundary", async () => {
  const { importGreenBook } = await importer();
  assert.equal((await importGreenBook({ from: fixture(), asOf: date, previousCount: 5 })).records.length, 4);
  await assert.rejects(importGreenBook({ from: fixture(), asOf: date, previousCount: 6 }), /floor|80%/);
  await assert.rejects(importGreenBook({ from: fixture("-truncated.csv"), asOf: date, previousCount: 4 }), /floor|80%/);
});

test("unit: new conditional approvals are disagreements and historical conditional approvals stay reported", async () => {
  const { parseGreenBook, crossCheckGreenBook } = await logic();
  const row = { ...parseGreenBook(csv).records[2], type: "CNADA", status: "conditionally-approved" };
  const first = crossCheckGreenBook({ drugs: [] }, [row]);
  assert.deepEqual(first.sourceDisagreements.map((d) => d.kind), ["new-green-book-only"]);
  const second = crossCheckGreenBook({ drugs: [] }, [row], { previousCrossCheck: first.crossCheck });
  assert.deepEqual(second.sourceDisagreements, []);
  assert.deepEqual(second.crossCheck.unmatchedGreenBook, [row]);
});

test("unit: failed download, HTML response, non-FDA URL and absent date fail closed", async () => {
  const { importGreenBook } = await importer();
  const url = "https://www.fda.gov/synthetic.csv";
  for (const fetchImpl of [async () => { throw Error("offline"); }, async () => ({ ok: false, status: 503 }), async () => ({ ok: true, text: async () => "<html>not CSV</html>" })]) {
    await assert.rejects(importGreenBook({ url, asOf: date, fetchImpl }), /offline|503|header/i);
  }
  await assert.rejects(importGreenBook({ url: "https://example.test/data.csv", asOf: date }), /FDA/);
  await assert.rejects(importGreenBook({ from: fixture() }), /as.of/i);
});

test("integration: build publishes source hashes, matches, counts and K1 reports", async (t) => {
  const outputDir = await temp(t);
  const result = await buildCatalog({ outputDir, sources: [source], greenBook: { from: fixture(), asOf: date, labelersFrom: fixture("-labelers.xml") } });
  assert.equal(result.manifest.sources.greenBook.recordCount, 4);
  assert.equal(result.manifest.sources.greenBook.asOf, date);
  assert.equal(result.manifest.sources.greenBook.inputs[0].sha256, createHash("sha256").update(csv).digest("hex"));
  assert.equal(result.manifest.sources.greenBook.labelers.inputs[0].sha256, createHash("sha256").update(xml).digest("hex"));
  assert.deepEqual(result.diff.importers.greenBook, { status: "ok", records: 4, matched: 3, unmatched: 1, unparseable: 0, unparseableThreshold: 0 });
  assert.equal(result.diff.importers.ecfr.records, 4);
  assert.equal(result.diff.crossCheck.unmatchedGreenBook.length, 1);
  const second = await buildCatalog({ outputDir, sources: [source], greenBook: { from: fixture(), asOf: date, labelersFrom: fixture("-labelers.xml") } });
  assert.deepEqual(second.diff.sourceDisagreements.map((d) => d.kind), ["status-conflict"]);
  assert.match(await readFile(path.join(outputDir, "catalog-diff.md"), "utf8"), /status-conflict|source disagreements/i);
});

test("integration: truncated/failed Green Book builds publish no partial outputs", async (t) => {
  const outputDir = await temp(t);
  await buildCatalog({ outputDir, sources: [source], greenBook: { from: fixture(), asOf: date, labelersFrom: fixture("-labelers.xml") } });
  const files = ["fda-approved-drugs.json", "catalog-manifest.json", "catalog-diff.json", "catalog-diff.md"];
  const before = await Promise.all(files.map((f) => readFile(path.join(outputDir, f), "utf8")));
  for (const greenBook of [{ from: fixture("-truncated.csv"), asOf: date }, { url: "https://www.fda.gov/synthetic.csv", asOf: date, fetchImpl: async () => { throw Error("offline"); } }, { from: fixture("-unknown-header.csv"), asOf: date }]) {
    await assert.rejects(buildCatalog({ outputDir, sources: [source], greenBook }), /greenBook:.*floor|greenBook:.*offline|greenBook:.*header/i);
    assert.deepEqual(await Promise.all(files.map((f) => readFile(path.join(outputDir, f), "utf8"))), before);
  }
});

test("integration: disabled source is explicit in manifest/diff and get_approved_drug returns applications", async (t) => {
  const outputDir = await temp(t);
  const result = await buildCatalog({ outputDir, sources: [source], greenBook: null });
  assert.equal(result.manifest.sources.greenBook.status, "disabled");
  assert.deepEqual(result.diff.sourceDisagreements, []);
  assert.deepEqual(result.diff.importers.greenBook, { status: "disabled", reason: "source not verified (#97)" });
  const drugCatalog = createDrugCatalog({ catalogPath: path.join(outputDir, "fda-approved-drugs.json") });
  assert.deepEqual(drugCatalog.get("520.1").applications, []);
  const enabled = await buildCatalog({ outputDir, sources: [source], greenBook: { from: fixture(), asOf: date, labelersFrom: fixture("-labelers.xml") } });
  const tools = createVetTools({}, async () => {}, "rx", { catalog: createDrugCatalog({ catalog: enabled.catalog }) });
  const resultText = (await tools.find((tool) => tool.name === "get_approved_drug").execute("test", { cfr: "520.1" })).content[0].text;
  assert.match(resultText, /applications/);
  assert.match(resultText, /141-001/);
});

test("end-to-end: explicit local Green Book CLI build logs match rate, emits provenance and is offline", async (t) => {
  const from = await temp(t), outputDir = await temp(t);
  for (const part of [520, 522, 524, 526, 529]) {
    const rows = Array.from({ length: 21 }, (_, i) => `<DIV8 N="${part}.${i + 1}" TYPE="SECTION"><HEAD>§ ${part}.${i + 1} ${i === 0 ? "Alpha" : "Beta"}.</HEAD><P>(b) Sponsors. See No. 012345 in § 510.600.</P><P>(c) Conditions of use in dogs.</P></DIV8>`).join("");
    await writeFile(path.join(from, `part${part}.xml`), `<DIV5 N="${part}">${rows}</DIV5>`);
  }
  await writeFile(path.join(from, "part510.xml"), xml);
  const args = ["scripts/build-catalog.js", "--from", from, "--date", date, "--out", outputDir, "--green-book", fixture(), "--green-book-as-of", date];
  const output = execFileSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, GREEN_BOOK_SOURCE: "" } });
  assert.match(output, /Green Book.*3\/4.*75\.00%/i);
  const manifest = JSON.parse(await readFile(path.join(outputDir, "catalog-manifest.json"), "utf8"));
  assert.equal(manifest.sources.greenBook.recordCount, 4);
  const diff = JSON.parse(await readFile(path.join(outputDir, "catalog-diff.json"), "utf8"));
  assert.deepEqual(diff.importers.ecfr, { status: "ok", records: 105, unparseable: 0, unparseableThreshold: 0, skipped: [] });
  assert.equal(diff.importers.greenBook.status, "ok");
  assert.deepEqual(createDrugCatalog({ catalogPath: path.join(outputDir, "fda-approved-drugs.json") }).get("520.1").applications, ["141-001"]);
  execFileSync(process.execPath, ["scripts/importers/green-book.js", "--from", fixture(), "--as-of", date, "--previous-count", "5"], { stdio: "pipe" });
});

test("integration: eCFR import counts skipped non-reserved sections without changing parsed drugs", async (t) => {
  const from = await temp(t), outputDir = await temp(t);
  for (const part of [520, 522, 524, 526, 529]) {
    const rows = Array.from({ length: 21 }, (_, i) => `<DIV8 N="${part}.${i}" TYPE="SECTION"><HEAD>§ ${part}.${i} Synthetic.</HEAD><P>Conditions of use in dogs.</P></DIV8>`).join("");
    await writeFile(path.join(from, `part${part}.xml`), `<DIV5 N="${part}">${rows}<DIV8 N="${part}.998" TYPE="SECTION"><HEAD>§ ${part}.998 [Reserved]</HEAD></DIV8><DIV8 N="${part}.999" TYPE="SECTION"><HEAD>§ ${part}.999 Missing text.</HEAD></DIV8></DIV5>`);
  }
  const imported = await importFdaDrugs({ from, date });
  assert.equal(imported.catalog.drugs.length, 105);
  assert.deepEqual(imported.importer, { status: "ok", records: 105, unparseable: 5, unparseableThreshold: 0,
    skipped: [520, 522, 524, 526, 529].map((part) => `21 CFR ${part}.999`) });
  const built = await buildCatalog({ from, date, outputDir, greenBook: null });
  assert.deepEqual(built.diff.importers.ecfr, imported.importer);
});

test("integration: reused catalog coverage is unknown, never an invented zero", async (t) => {
  const outputDir = await temp(t);
  const largeSource = { ...source, run: async () => ({ ...(await source.run()), catalog: { ...catalog, drugs: Array.from({ length: 100 }, (_, n) => section(n + 1, "Synthetic")) } }) };
  await buildCatalog({ sources: [largeSource], outputDir, greenBook: null });
  const result = await buildCatalog({ outputDir, deaOnly: true, greenBook: null });
  assert.deepEqual(result.diff.importers.ecfr, { status: "unknown", reason: "raw eCFR XML not retained" });
});
