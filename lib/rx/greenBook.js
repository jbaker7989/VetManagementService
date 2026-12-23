import { decode } from "./ecfrParser.js";

// Provisional CSV interface, NOT verified against a real FDA edition. See the
// owner checklist. Unknown headers fail closed, rather than guessing aliases.
export const GREEN_BOOK_HEADERS = Object.freeze({
  "Application Number": "applicationNumber", "Application Type": "type",
  "Trade Name": "tradeName", "Active Ingredients": "ingredients",
  Sponsor: "sponsor", Species: "species", Status: "status", CFR: "cfr",
});
const required = Object.keys(GREEN_BOOK_HEADERS).filter((key) => key !== "CFR");
const normalized = (value) => String(value).normalize("NFKC").toLowerCase().replace(/[.,®™]/g, "").replace(/\s+/g, " ").trim();
const list = (value) => value.split(";").map((s) => s.trim()).filter(Boolean);
const cfrKey = (value) => {
  const match = /^(?:21\s+CFR\s+)?(?:§\s*)?(5\d{2}\.\d+[a-z]?)$/i.exec(value.trim());
  if (!match) throw Error(`Invalid CFR citation: ${value}`);
  return match[1].toLowerCase();
};

function csvRows(raw) {
  const rows = [], row = [];
  let field = "", quoted = false, closed = false;
  raw = raw.replace(/^\uFEFF/, "");
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (quoted) {
      if (char === '"') {
        if (raw[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else field += char;
      continue;
    }
    if (char === '"') {
      if (field || closed) throw Error("Malformed CSV quote");
      quoted = true;
    } else if (char === "," || char === "\n" || char === "\r") {
      row.push(field); field = ""; closed = false;
      if (char !== ",") {
        if (row.some((value) => value.trim())) rows.push([...row]);
        row.length = 0;
        if (char === "\r" && raw[i + 1] === "\n") i++;
      }
    } else {
      if (closed) throw Error("Malformed CSV after closing quote");
      field += char;
    }
  }
  if (quoted) throw Error("Unterminated CSV field");
  if (field || row.length || closed) { row.push(field); rows.push([...row]); }
  return rows;
}

export function parseGreenBook(raw) {
  const [headers, ...rows] = csvRows(raw);
  if (!headers || new Set(headers).size !== headers.length || headers.some((h) => !Object.hasOwn(GREEN_BOOK_HEADERS, h)) || required.some((h) => !headers.includes(h))) {
    throw Error(`Green Book header mismatch; expected ${Object.keys(GREEN_BOOK_HEADERS).join(", ")} (CFR optional)`);
  }
  const records = rows.map((row, index) => {
    if (row.length !== headers.length) throw Error(`Green Book row ${index + 2}: column count mismatch`);
    const value = Object.fromEntries(headers.map((h, i) => [GREEN_BOOK_HEADERS[h], row[i].trim()]));
    if (!/^\d{3}-\d{3}$/.test(value.applicationNumber)) throw Error(`Green Book row ${index + 2}: invalid application number`);
    if (!["NADA", "ANADA", "CNADA"].includes(value.type)) throw Error(`Green Book row ${index + 2}: invalid application type`);
    if (!["approved", "withdrawn", "conditionally-approved"].includes(value.status)) throw Error(`Green Book row ${index + 2}: unknown status`);
    if (!value.tradeName || !value.sponsor || !list(value.ingredients).length) throw Error(`Green Book row ${index + 2}: missing required value`);
    return { ...value, ingredients: list(value.ingredients), species: list(value.species), cfr: value.cfr ? cfrKey(value.cfr) : null };
  });
  if (!records.length) throw Error("Green Book contains no data rows");
  const applications = new Map();
  for (const row of records) {
    const key = `${row.type}:${row.applicationNumber}`;
    if (applications.has(key) && applications.get(key) !== row.status) throw Error(`Conflicting status rows for application ${key}`);
    applications.set(key, row.status);
  }
  return { records, unparseable: 0, unparseableThreshold: 0 };
}

const plain = (value) => decode(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
export function parseLabelerCodes(xml) {
  const section = /<DIV8\b[^>]*\bN="510\.600"[^>]*>([\s\S]*?)<\/DIV8>/i.exec(xml)?.[1];
  if (!section) throw Error("Missing sponsor labeler section 510.600");
  const labelers = new Map();
  for (const row of section.matchAll(/<(?:TROW|ROW)\b[^>]*>([\s\S]*?)<\/(?:TROW|ROW)>/gi)) {
    const cells = [...row[1].matchAll(/<(?:ENT|ENTRY)\b[^>]*>([\s\S]*?)<\/(?:ENT|ENTRY)>/gi)].map((cell) => plain(cell[1]));
    const code = cells.find((cell) => /^\d{6}$/.test(cell));
    // The source table has name/address then code (or code then name/address).
    const name = cells.find((cell) => cell !== code && /[a-z]/i.test(cell));
    if (!code || !name) continue;
    const key = normalized(name);
    if (!labelers.has(key)) labelers.set(key, new Set());
    labelers.get(key).add(code);
  }
  if (!labelers.size) throw Error("No sponsor labeler codes parsed from 510.600");
  return labelers;
}

function sponsorCodes(drug) {
  const clause = /\bSponsors?\.\s*([\s\S]*?)(?=\n\([a-z]\)|$)/i.exec(drug.text ?? "")?.[1] ?? "";
  return new Set(clause.match(/\b\d{6}\b/g) ?? []);
}
function ingredientKey(values) { return values.map(normalized).sort().join(";"); }
function drugIngredients(drug) {
  // Exact whole ingredient lists only. No fuzzy names, substring or salt stripping.
  return drug.ingredients ?? drug.name.replace(/\.$/, "").split(/\s+(?:and|with)\s+|\s*;\s*/i);
}

export function crossCheckGreenBook(catalog, records, { labelers = new Map(), previousCatalog = { drugs: [] }, previousCrossCheck = {} } = {}) {
  const drugs = catalog.drugs.map((drug) => ({ ...drug, applications: [] }));
  const byCfr = new Map(drugs.map((drug) => [cfrKey(drug.cfr), drug]));
  const oldCfr = new Set(previousCatalog.drugs.map((drug) => cfrKey(drug.cfr)));
  const oldApplications = new Set(previousCatalog.drugs.flatMap((drug) => drug.applications ?? []));
  const oldUnmatched = new Set((previousCrossCheck.unmatchedGreenBook ?? []).filter((row) => row.status !== "withdrawn").map((row) => `${row.type}:${row.applicationNumber}`));
  const sourceDisagreements = [], unmatchedGreenBook = [], matchedCfr = new Set();
  let matched = 0;
  for (const row of records) {
    const codes = labelers.get(normalized(row.sponsor));
    const matches = row.cfr
      ? [byCfr.get(cfrKey(row.cfr))].filter(Boolean)
      : drugs.filter((drug) => codes && ingredientKey(drugIngredients(drug)) === ingredientKey(row.ingredients) && [...sponsorCodes(drug)].some((code) => codes.has(code)));
    if (!matches.length) {
      unmatchedGreenBook.push({ ...row });
      if (row.status !== "withdrawn" && !oldApplications.has(row.applicationNumber) && !oldUnmatched.has(`${row.type}:${row.applicationNumber}`)) {
        sourceDisagreements.push({ kind: "new-green-book-only", cfr: row.cfr ?? null, applicationNumber: row.applicationNumber, detail: `${row.type} ${row.applicationNumber}: new Green Book approval has no matched CFR section` });
      }
      continue;
    }
    matched++;
    for (const drug of matches) {
      if (!drug.applications.includes(row.applicationNumber)) drug.applications.push(row.applicationNumber);
      matchedCfr.add(cfrKey(drug.cfr));
      if ((row.status === "withdrawn") !== (drug.status === "withdrawn")) {
        sourceDisagreements.push({ kind: "status-conflict", cfr: cfrKey(drug.cfr), applicationNumber: row.applicationNumber, detail: `${row.type} ${row.applicationNumber}: Green Book ${row.status}; CFR ${drug.status ?? "approved"}` });
      }
    }
  }
  const unmatchedCfr = drugs.filter((drug) => !matchedCfr.has(cfrKey(drug.cfr))).map((drug) => ({ cfr: cfrKey(drug.cfr), status: drug.status ?? "approved", detail: "No Green Book application matched this CFR section" }));
  for (const row of unmatchedCfr) if (row.status === "approved" && !oldCfr.has(row.cfr)) {
    sourceDisagreements.push({ kind: "new-cfr-only", cfr: row.cfr, applicationNumber: null, detail: "New CFR approval has no matched Green Book application" });
  }
  for (const drug of drugs) drug.applications.sort();
  const unique = [...new Map(sourceDisagreements.map((row) => [`${row.kind}:${row.cfr}:${row.applicationNumber}`, row])).values()];
  return { catalog: { ...catalog, drugs }, sourceDisagreements: unique, crossCheck: { unmatchedGreenBook, unmatchedCfr }, matched, unmatched: records.length - matched };
}
