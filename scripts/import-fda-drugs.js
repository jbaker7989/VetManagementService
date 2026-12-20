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
import { fileURLToPath } from "node:url";
import { parseEcfrPart, PARTS } from "../lib/rx/ecfrParser.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = path.join(ROOT, "agent-home", "rx", "fda-approved-drugs.json");
const ECFR = "https://www.ecfr.gov/api/versioner/v1";

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function latestIssueDate() {
  const response = await fetch(`${ECFR}/titles.json`, { headers: { "Accept-Encoding": "gzip" } });
  if (!response.ok) throw new Error(`eCFR titles request failed: HTTP ${response.status}`);
  const title = (await response.json()).titles.find((t) => t.number === 21);
  if (!title?.up_to_date_as_of) throw new Error("eCFR did not report a current date for title 21");
  return title.up_to_date_as_of;
}

async function loadPart(part, { from, date }) {
  if (from) return fs.readFile(path.join(from, `part${part}.xml`), "utf8");
  const response = await fetch(`${ECFR}/full/${date}/title-21.xml?part=${part}`, { headers: { "Accept-Encoding": "gzip" } });
  if (!response.ok) throw new Error(`eCFR part ${part} request failed: HTTP ${response.status}`);
  return response.text();
}

async function main() {
  const from = argValue("--from");
  const date = argValue("--date") ?? (from ? argValue("--as-of") : await latestIssueDate());
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Give --date YYYY-MM-DD (or --as-of with --from)");

  const drugs = [];
  for (const part of PARTS) drugs.push(...parseEcfrPart(await loadPart(part, { from, date })));
  if (drugs.length < 100) throw new Error(`Only ${drugs.length} drug sections parsed; refusing to write a partial catalog`);

  const catalog = {
    source: "21 CFR parts 520, 522, 524, 526, 529 (FDA Center for Veterinary Medicine approved new animal drugs)",
    sourceUrl: "https://www.ecfr.gov/current/title-21/chapter-I/subchapter-E",
    asOf: date,
    drugCount: drugs.length,
    drugs,
  };
  await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
  await fs.writeFile(OUTPUT, JSON.stringify(catalog, null, 1) + "\n");
  console.log(`Wrote ${drugs.length} approved drug sections as of ${date} to ${path.relative(ROOT, OUTPUT)}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
