// Read paragraph structure, never parenthesised cross-references inside prose.
// Each species scope succeeds independently; unrelated malformed blocks cannot
// hide otherwise verifiable doses for the patient's species.
import { speciesIn } from "./ecfrParser.js";

const normalize = text => text.replace(/\s+/gu, " ").trim();
const failure = () => ({ ok: false, reason: "species subsection not found" });
const labelPattern = /^(Amounts?(?: and indications(?: for use)?)?|Indications?(?: for use| of use)?(?: and amounts?)?|Dosage(?:\/indications for use)?|Limitations?)\s*[.—–-]\s*/iu;
const headingDelimiter = /(?:Conditions of use|Amounts?(?: and indications(?: for use)?)?|Indications?(?: for use| of use)?(?: and amounts?)?|Dosage(?:\/indications for use)?|Limitations?)\.\s*$/iu;
const rank = marker => /^\d+$/u.test(marker) ? 1 : /^[A-Z]+$/u.test(marker) ? 3
  : /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii|xiii|xiv|xv)$/u.test(marker) ? 2 : 0;

function speciesHeading(text) {
  if (labelPattern.test(text) || /^Conditions of use\b/iu.test(text)) return null;
  const heading = /^([^.—–:\n-]+)[.—–:-]/u.exec(text);
  if (!heading || /^(?:For|Use|Administer|It|The|Do|Federal|Not|No|Treatment|Prevention)\b/iu.test(heading[1])) return null;
  const firstWord = heading[1].split(/\s+/u)[0];
  if (!speciesIn(firstWord).length && !/^(?:Growing|Beef|Dairy|Nonlactating|Lactating|Dry|Adult|Young|Mature|Replacement|Female|Male|Weaned|Unweaned|Suckling|Preruminating|Nonruminating|Finishing|Feeder)\b/iu.test(firstWord)) return null;
  if (/\b(?:should|must|are|is|may|will|administer|administered|given|applied)\b/iu.test(heading[1]) ||
      /^(?:Capsules?|Tablets?|Preparations?|Products?)\b/iu.test(heading[1])) return null;
  const species = speciesIn(heading[1]);
  return species.length ? { species, heading: normalize(heading[1]).toLowerCase(), length: heading[0].length } : null;
}

function paragraphTree(source) {
  const root = { start: 0, contentStart: 0, end: source.length, rank: -1, children: [] };
  const tokens = [];
  for (const match of source.matchAll(/\(([a-z]+|\d+)\)\s*/giu)) {
    const prefix = source.slice(0, match.index);
    const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
    const prior = tokens.at(-1);
    const sincePrior = source.slice(prior?.contentStart ?? 0, match.index).trim();
    // The first child often shares its heading's line: “Dogs—(i)” or
    // “Conditions of use. (1)”. These are heading delimiters, not prose refs.
    const afterHeading = headingDelimiter.test(sincePrior) ||
      (speciesHeading(sincePrior)?.length === sincePrior.length);
    if (line.trim() && !/[—–-]\s*$/u.test(prefix) && !afterHeading) continue;
    tokens.push({ start: match.index, marker: `(${match[1]})`, contentStart: match.index + match[0].length,
      end: source.length, rank: rank(match[1]), children: [] });
  }
  const stack = [root];
  for (const token of tokens) {
    const parentSpecies = [...stack].reverse().find(node => speciesHeading(source.slice(node.contentStart, source.indexOf("\n", node.contentStart) < 0 ? source.length : source.indexOf("\n", node.contentStart))));
    if (parentSpecies && token.rank <= parentSpecies.rank && labelPattern.test(source.slice(token.contentStart))) token.rank = parentSpecies.rank + 1;
    while (stack.at(-1).rank >= token.rank) stack.pop().end = token.start;
    stack.at(-1).children.push(token);
    stack.push(token);
  }
  const prepare = node => {
    node.own = source.slice(node.contentStart, node.children[0]?.start ?? node.end).trim();
    node.full = source.slice(node.contentStart, node.end).trim();
    node.children.forEach(prepare);
  };
  prepare(root);
  return root;
}

const descendants = node => node.children.flatMap(child => [child, ...descendants(child)]);
const doseProse = text => /\b(?:administer(?:ed)?|apply|instill|infuse|inject|implant|milligrams?|milliliters?|mg|mcg|grams?|tablets?|drops?|mL)\b/iu.test(text);
const sentenceSegments = new Intl.Segmenter("en", { granularity: "sentence" });
function scopedProse(text, species) {
  return [...sentenceSegments.segment(text)].flatMap(({ segment }) => segment.split(/(?<=;)\s+/u)).map(segment => {
    const names = speciesIn(segment);
    return !names.length || names.includes(species) ? segment : "";
  }).join(" ");
}

function scopedText(node, species, stripLabel = false, filterProse = false) {
  const heading = speciesHeading(node.own);
  if (heading && !heading.species.includes(species)) return "";
  const label = labelPattern.exec(node.own);
  let own = node.own;
  if (heading) own = own.slice(heading.length).trim();
  else if (stripLabel && label) own = own.slice(label[0].length).trim();
  if (filterProse) own = scopedProse(own, species);
  const children = node.children.map(child => {
    const content = scopedText(child, species, false, filterProse);
    return content ? `${speciesHeading(child.own) ? "" : child.marker} ${content}` : "";
  });
  return normalize([own, ...children].join(" "));
}

function readClauses(node, heading, species) {
  const included = child => {
    const named = speciesHeading(child.own);
    return named && !named.species.includes(species) ? [] : [child, ...child.children.flatMap(included)];
  };
  const nodes = included(node);
  // Inline numbered headings are not paragraph structure. Reject ambiguous
  // malformed formatting rather than accidentally swallowing another dose.
  if (nodes.some(child => /\([a-z\d]+\)\s*(?:Amount|Indications|Limitations|Dogs|Cats|Puppies|Foals)\b/iu.test(child.own))) return null;
  const parts = { amount: [], indications: [], limitations: [] };
  for (const child of nodes) {
    const label = labelPattern.exec(child.own);
    if (!label) continue;
    const words = label[1].toLowerCase();
    const content = scopedText(child, species, true, !/limitation/u.test(words));
    if (/amount|dosage/u.test(words)) parts.amount.push(content);
    if (/indication/u.test(words)) parts.indications.push(content);
    if (/limitation/u.test(words)) parts.limitations.push(content);
  }
  if (!parts.amount.length) {
    // Older labels combine dose and purpose in a species-prefixed paragraph.
    if (heading && !nodes.some(child => labelPattern.test(child.own))) {
      const candidates = node.children.length ? node.children : [node];
      for (const child of candidates) {
        const free = scopedText(child, species, false, true).replace(/^Conditions of use\b[^.—–]*[.—–]\s*/iu, "");
        if (doseProse(free) && /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\b/iu.test(free)) parts.amount.push(free);
        if (/\b(?:treatment|prevention|used|indicated|intended|control)\b/iu.test(free)) parts.indications.push(free);
      }
    }
  }
  if (!parts.amount.some(Boolean)) return null;
  return { amount: parts.amount.join(" "), indications: parts.indications.join(" "),
    limitations: parts.limitations.join(" "), text: scopedText(node, species, false, true) };
}

export function speciesSubsections(section) {
  if (typeof section?.text !== "string") return failure();
  const tree = paragraphTree(section.text);
  const conditions = [tree, ...descendants(tree)].filter(node => /^Conditions of use\b/iu.test(node.own));
  const bySpecies = new Map();
  const ambiguous = new Set();
  for (const condition of conditions) {
    const seen = new Set();
    const header = condition.own.replace(/^Conditions of use\b/iu, "");
    const explicit = speciesIn(header);
    const labeled = descendants(condition).filter(node => /^(?:Indications?|Amounts?.*indications|Dosage\/indications)/iu.test(node.own));
    const namedInClauses = descendants(condition).flatMap(node => speciesHeading(node.own)?.species ?? []);
    const indicationSpecies = labeled.flatMap(node => speciesIn(node.full.split(/\b(?:do not|not for|not intended)\b/iu)[0]));
    const declaredSpecies = [condition, ...descendants(condition)].flatMap(node => {
      const declaration = /\b(?:For use only (?:on|in)|(?:The drug|It) is (?:intended|indicated|used|administered))\b([^.]*)/iu.exec(node.own);
      return declaration ? speciesIn(declaration[0]) : [];
    });
    const fallback = explicit.length ? explicit : section.species?.length === 1 ? section.species
      : [...new Set([...namedInClauses, ...indicationSpecies, ...declaredSpecies])].filter(name => section.species?.includes(name));
    const add = (names, node, heading, identity) => {
      for (const name of names) {
        const value = readClauses(node, heading, name);
        if (!value) continue;
        const key = `${name}:${identity}`;
        if (seen.has(key)) { ambiguous.add(name); bySpecies.delete(name); continue; }
        seen.add(key);
        if (ambiguous.has(name)) continue;
        const prior = bySpecies.get(name);
        bySpecies.set(name, prior ? Object.fromEntries(Object.keys(value).map(key => [key, `${prior[key]} ${value[key]}`.trim()])) : value);
      }
    };
    const named = condition.children.filter(node => speciesHeading(node.own));
    if (named.length) {
      for (const node of named) {
        const heading = speciesHeading(node.own);
        add(heading.species, node, heading, heading.heading);
      }
    } else if (fallback.length) {
      add(fallback, condition, { length: condition.own.length }, "conditions");
    }
  }
  return bySpecies.size ? { ok: true, bySpecies } : failure();
}
