import { decode } from "./ecfrParser.js";

// Observe the existing parser's omissions; do not change what it parses. Reserved
// sections are deliberately not drug records. Retained raw XML is required.
export function ecfrCoverage(xml, drugs) {
  const parsed = new Set(drugs.map((drug) => drug.cfr));
  const skipped = [];
  for (const match of xml.matchAll(/<DIV8\b([^>]*)>([\s\S]*?)(?=<DIV8\b|$)/g)) {
    const [, attributes, body] = match;
    if (!/\bTYPE="SECTION"/.test(attributes)) continue;
    const number = /\bN="([^"]+)"/.exec(attributes)?.[1];
    const heading = decode((/<HEAD>([\s\S]*?)<\/HEAD>/.exec(body)?.[1] ?? "").replace(/<[^>]*>/g, ""));
    if (/\[Reserved\]/i.test(heading)) continue;
    const cfr = number ? `21 CFR ${number}` : "unknown section (missing N attribute)";
    if (!parsed.has(cfr)) skipped.push(cfr);
  }
  return { status: "ok", records: drugs.length, unparseable: skipped.length, unparseableThreshold: 0, skipped };
}
