// Read only explicit Conditions of use species headings. Species mentioned in
// dose prose or warnings are never evidence that a paragraph applies to them.
import { speciesIn } from "./ecfrParser.js";

const normalize = (text) => text.replace(/\s+/gu, " ").trim();
const failure = () => ({ ok: false, reason: "species subsection not found" });
const level = (marker) => /^\d+$/u.test(marker) ? "number" : /^[IVXLCDM]+$/u.test(marker) ? "upper-roman"
  : /^[ivxlcdm]+$/u.test(marker) ? "roman" : /^[A-Z]+$/u.test(marker) ? "upper" : "letter";
const markers = (text) => [...text.matchAll(/\(([a-z]+|\d+)\)\s+/giu)];

function clauses(text) {
  const headings = [...text.matchAll(/\(([a-z]+|\d+)\)\s*(Amount|Indications(?: for use)?|Limitations)\.\s*/giu)];
  if (headings.length < 2 || headings[0].index !== 0 || headings[0][2].toLowerCase() !== "amount") return null;
  const depth = level(headings[0][1]);
  if (headings.some(heading => level(heading[1]) !== depth)) return null;
  const result = { amount: "", indications: "", limitations: "", text };
  const seen = new Set();
  for (const [index, heading] of headings.entries()) {
    const key = heading[2].toLowerCase().startsWith("indications") ? "indications" : heading[2].toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    const end = headings[index + 1]?.index ?? text.length;
    const content = text.slice(heading.index + heading[0].length, end).trim();
    // Unknown sibling paragraphs or species divisions inside a clause need a
    // richer parser; do not accidentally include them in this species' quote.
    if (markers(content).some(marker => {
      if (level(marker[1]) === depth) return true;
      const nestedHeading = /^([^().—–-]+)[.—–-]/u.exec(content.slice(marker.index + marker[0].length));
      return nestedHeading && speciesIn(nestedHeading[1]).length > 0;
    })) return null;
    result[key] = content;
  }
  return result.amount && result.indications ? result : null;
}

export function speciesSubsections(section) {
  if (typeof section?.text !== "string") return failure();
  const source = section.text;
  const start = /Conditions of use\b/iu.exec(source);
  if (!start || /Conditions of use\b/iu.test(source.slice(start.index + start[0].length))) return failure();
  // Conditions normally end the regulation. Bound any following lettered
  // regulation paragraphs so they cannot become label cautions in this one.
  const parent = /\(([a-z])\)\s*$/iu.exec(source.slice(0, start.index));
  let body = source.slice(start.index + start[0].length);
  if (parent) {
    const next = [...body.matchAll(/(?:^|\n)\(([a-z])\)\s+/giu)]
      .find(marker => marker[1].toLowerCase() > parent[1].toLowerCase());
    if (next) body = body.slice(0, next.index);
  }
  body = normalize(body);
  const first = markers(body)[0];
  if (!first) return failure();
  const heading = body.slice(0, first.index).replace(/^[.\s—–-]+|[.\s—–-]+$/gu, "");
  const bySpecies = new Map();
  const add = (names, content) => {
    const parsed = clauses(content);
    if (!parsed || names.some(name => bySpecies.has(name))) return false;
    for (const name of names) bySpecies.set(name, { ...parsed });
    return true;
  };

  if (heading) {
    const names = speciesIn(heading);
    if (!names.length || !add(names, body.slice(first.index))) return failure();
  } else {
    const depth = level(first[1]);
    const paragraphs = markers(body).filter(marker => level(marker[1]) === depth);
    for (const [index, marker] of paragraphs.entries()) {
      const content = body.slice(marker.index + marker[0].length, paragraphs[index + 1]?.index ?? body.length).trim();
      if (/^\[Reserved\][.]?$/iu.test(content)) continue;
      const child = markers(content)[0];
      if (!child) {
        if (/^[^()]+[—–-]\s*\[Reserved\][.]?$/iu.test(content)) continue;
        return failure();
      }
      const speciesHeading = content.slice(0, child.index);
      if (!/[—–.-]\s*$/u.test(speciesHeading)) return failure();
      const names = speciesIn(speciesHeading);
      if (!names.length || !add(names, content.slice(child.index))) return failure();
    }
  }
  return bySpecies.size ? { ok: true, bySpecies } : failure();
}
