// Parses one eCFR part XML (21 CFR 520/522/524/526/529) into approved-drug sections.
// Text is kept verbatim (tags stripped, entities decoded) so the Rx agent quotes the regulation, never a paraphrase.

export const PARTS = Object.freeze([520, 522, 524, 526, 529]);

export const PART_ROUTES = Object.freeze({
  520: "oral",
  522: "implantation or injectable",
  524: "ophthalmic and topical",
  526: "intramammary",
  529: "certain other dosage forms",
});

// Species words as they appear in "Conditions of use" headings, mapped to one canonical name.
const SPECIES_TERMS = [
  ["dog", /\b(dogs?|puppies|puppy|canines?)\b/i],
  ["cat", /\b(cats?|kittens?|felines?)\b/i],
  ["horse", /\b(horses?|equines?|foals?|ponies|pony|mares?|stallions?)\b/i],
  ["cattle", /\b(cattle|cows?|calves|calf|heifers?|steers?|bulls?|bovine)\b/i],
  ["swine", /\b(swine|pigs?|hogs?|sows?|gilts?|boars?)\b/i],
  ["sheep", /\b(sheep|lambs?|ewes?)\b/i],
  ["goat", /\b(goats?|kids)\b/i],
  ["chicken", /\b(chickens?|broilers?|layers?|pullets?)\b/i],
  ["turkey", /\b(turkeys?|poults?)\b/i],
  ["fish", /\b(fish|salmonids?|catfish|trout)\b/i],
  ["ferret", /\b(ferrets?)\b/i],
  ["rabbit", /\b(rabbits?)\b/i],
  ["bird", /\b(birds?|psittacines?|pigeons?)\b/i],
];

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decode(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

const plain = (xml) => decode(xml.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

export function speciesIn(text) {
  return SPECIES_TERMS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

export function parseEcfrPart(xml) {
  const part = Number(/<DIV5 N="(\d+)"/.exec(xml)?.[1]);
  if (!PARTS.includes(part)) throw new Error("Not an eCFR part 520/522/524/526/529 document");
  const sections = [];
  for (const match of xml.matchAll(/<DIV8 N="([^"]+)" TYPE="SECTION"[^>]*>([\s\S]*?)<\/DIV8>/g)) {
    const [, number, body] = match;
    const heading = plain(/<HEAD>([\s\S]*?)<\/HEAD>/.exec(body)?.[1] ?? "");
    const name = heading.replace(/^§\s*[\d.a-z]+\s*/i, "").replace(/\.$/, "").trim();
    const paragraphs = [...body.matchAll(/<P>([\s\S]*?)<\/P>/g)].map((p) => plain(p[1])).filter(Boolean);
    if (!name || /\[Reserved\]/i.test(name) || paragraphs.length === 0) continue;
    const text = paragraphs.join("\n");
    const conditions = text.slice(Math.max(0, text.search(/Conditions of use/i)));
    sections.push({
      cfr: `21 CFR ${number}`,
      part,
      route: PART_ROUTES[part],
      name,
      species: speciesIn(conditions),
      prescriptionOnly: /by or on the order of a licensed veterinarian/i.test(text),
      text,
    });
  }
  return sections;
}
