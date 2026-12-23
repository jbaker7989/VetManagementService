#!/usr/bin/env node
// Builds agent-home/rx/fda-approved-drugs.json, the Rx recommendation agent's ONLY drug reference.
//
// Source: 21 CFR parts 520, 522, 524, 526 and 529 (FDA Center for Veterinary Medicine), "New animal drugs"
// approved for use, with each drug's labeled conditions of use (species, amount, indications, limitations).
// These are the approvals the FDA Green Book lists; the regulations add the labeled dosing the Green Book lacks.
//
//   node scripts/import-fda-drugs.js                     fetch the latest eCFR issue
//   node scripts/import-fda-drugs.js --date 2026-12-17   fetch a specific eCFR issue date
//   node scripts/import-fda-drugs.js --from <dir>        parse already-downloaded part520.xml ... part529.xml
//
// The output is checked in so the server needs no outbound network. Refresh it when FDA amends these parts.

import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { parseEcfrPart, PARTS } from "../lib/rx/ecfrParser.js";
import { ecfrCoverage } from "../lib/rx/ecfrCoverage.js";

const ECFR = "https://www.ecfr.gov/api/versioner/v1";

async function latestIssueDate() {
  const response = await fetch(`${ECFR}/titles.json`, { headers: { "Accept-Encoding": "gzip" } });
  if (!response.ok) throw new Error(`eCFR titles request failed: HTTP ${response.status}`);
  const title = (await response.json()).titles.find((t) => t.number === 21);
  if (!title?.up_to_date_as_of) throw new Error("eCFR did not report a current date for title 21");
  return title.up_to_date_as_of;
}

async function loadPart(part, { from, date }) {
  if (from) return fs.readFile(path.join(from, `part${part}.xml`));
  const response = await fetch(`${ECFR}/full/${date}/title-21.xml?part=${part}`, { headers: { "Accept-Encoding": "gzip" } });
  if (!response.ok) throw new Error(`eCFR part ${part} request failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function importFdaDrugs({ from, date, now = () => new Date() } = {}) {
  date ??= from ? undefined : await latestIssueDate();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Give --date YYYY-MM-DD (or --as-of with --from)");

  const drugs = [], inputs = [], skipped = [];
  for (const part of PARTS) {
    try {
      const raw = await loadPart(part, { from, date });
      const parsed = parseEcfrPart(raw.toString("utf8"));
      drugs.push(...parsed);
      skipped.push(...ecfrCoverage(raw.toString("utf8"), parsed).skipped);
      inputs.push({ name: `part${part}.xml`, sha256: createHash("sha256").update(raw).digest("hex") });
    } catch (error) { throw new Error(`part${part}: ${error.message}`, { cause: error }); }
  }
  if (drugs.length < 100) throw new Error(`Only ${drugs.length} drug sections parsed; refusing to write a partial catalog`);

  const catalog = {
    source: "21 CFR parts 520, 522, 524, 526, 529 (FDA Center for Veterinary Medicine approved new animal drugs)",
    sourceUrl: "https://www.ecfr.gov/current/title-21/chapter-I/subchapter-E",
    asOf: date,
    drugCount: drugs.length,
    drugs,
  };
  return { catalog, importer: { status: "ok", records: drugs.length, unparseable: skipped.length, unparseableThreshold: 0, skipped },
    provenance: { asOf: date, fetchedAt: now().toISOString(), url: `${ECFR}/full/${date}/title-21.xml`, inputs } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  import("./build-catalog.js").then(({ buildCatalogCli }) => buildCatalogCli()).catch((error) => {
    console.error(error.message); process.exitCode = 1;
  });
}
