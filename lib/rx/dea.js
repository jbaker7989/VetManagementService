// Ingredient scheduling from numbered substance entries, never from exception prose.
// Concentration/formulation exemptions require review; the most restrictive match wins.
import { readFileSync } from 'node:fs';
import { decode } from './ecfrParser.js';
import { perVersion } from './activeCatalog.js';

export const DEA_SCHEDULES = Object.freeze(['II', 'III', 'IV', 'V']);
// Build floor (scripts/build-catalog.js): these ingredients must parse to these schedules before a catalog is published.
// Manual medication entries are matched against the larger reviewed list in agent-home/rx/dea-controlled-names.json.
export const KNOWN_CONTROLLED = Object.freeze({
  butorphanol: 'IV', ketamine: 'III', phenobarbital: 'IV', tramadol: 'IV',
  buprenorphine: 'III', diazepam: 'IV', midazolam: 'IV', pentobarbital: 'II',
  hydromorphone: 'II', fentanyl: 'II', tiletamine: 'III', zolazepam: 'III',
});
const plain = (xml) => decode(xml.replace(/<[^>]+>/g, '')).replace(/\s+/gu, ' ').trim();
// #51: NFKC; then decompose (NFD) and strip combining marks (\p{M}), so accents cannot hide a name; map the dotless ı to i;
// remove Unicode format characters (zero-width spaces and joiners, soft hyphens, bidi marks: category Cf); collapse
// whitespace. Used for every medication name before it is scheduled or saved.
// The micro sign (U+00B5, which NFKC turns into Greek mu U+03BC) in a unit such as "0.5 µg/kg" or "25 μL" becomes "mc"
// ("mcg" is the safe clinical abbreviation; "ug" is a known misreading hazard). Only a mu that starts a unit (after a digit,
// space, "/", "(" or the start, and before g or L) is mapped, so a mu used as a look-alike letter inside a name is still refused.
const MICRO_UNIT = /(?<=^|[\p{N}\s/(])[\u00b5\u03bc](?=[gGlL])/gu;
export const normalizeMedicationName = (text) => String(text ?? '').normalize('NFKC').replace(MICRO_UNIT, 'mc').normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/ı/gu, 'i').replace(/\p{Cf}/gu, '').normalize('NFC').replace(/\s+/gu, ' ').trim();
// #51: a letter outside the Latin script (Cyrillic or Greek look-alikes, for example). Clinic medication names are
// Latin-script, so the store refuses such names instead of trying to fold every confusable.
export const hasNonLatinLetter = (text) => /(?=\p{L})\P{Script=Latin}/u.test(normalizeMedicationName(text));
const normalize = (text) => normalizeMedicationName(text).toLowerCase();
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseDeaSchedules(xml) {
  const schedules = Object.fromEntries(DEA_SCHEDULES.map(s => [s, []]));
  for (const [index, schedule] of DEA_SCHEDULES.entries()) {
    const body = new RegExp(`<DIV8\\b[^>]*N="1308\\.${index + 12}"[^>]*>([\\s\\S]*?)<\\/DIV8>`).exec(xml)?.[1];
    if (!body) throw Error(`Missing DEA schedule ${schedule} section`);
    const names = new Set();
    // Both tables and paragraphs hold numbered entries. Ignore non-numbered aliases,
    // headings, reserved rows, and sentences describing exceptions/preparations.
    for (const entry of body.matchAll(/<(?:TD|P)\b[^>]*>([\s\S]*?)<\/(?:TD|P)>/g)) {
      const text = plain(entry[1]);
      const value = /^\([a-z0-9]+\)\s+(.+)$/i.exec(text)?.[1];
      if (!value || /^(?:Schedule|Unless|Any |Not more|Those |[\[]|Opium and opiate)/i.test(value)) continue;
      const name = normalize(value.split(/[,;(\[]|\s+or any\b/)[0].replace(/\s+\d{4}\.?$/, '').replace(/[.;]$/, ''));
      if (name && !/^(?:Narcotic drugs|Stimulants|Depressants|Anabolic steroids|Substances)/i.test(name)) names.add(name);
    }
    schedules[schedule] = [...names].sort();
  }
  return schedules;
}

export function scheduleFor(drug, { schedules, overrides } = {}) {
  if (!drug) return null;
  // Runtime trusts the built catalog field, not text in recommendation or medication input.
  if (!schedules) {
    if (drug.deaSchedule == null) return null;
    if (DEA_SCHEDULES.includes(drug.deaSchedule)) return drug.deaSchedule;
    throw Error('Invalid catalog DEA schedule');
  }
  overrides ??= [];
  const ingredient = normalize(drug.activeIngredients?.join?.(' ') ?? drug.name);
  for (const schedule of DEA_SCHEDULES) {
    const names = [...(schedules[schedule] ?? []), ...overrides.filter(o => o.schedule === schedule).map(o => o.ingredient)];
    if (names.some(name => new RegExp(`(?<![a-z0-9])${escape(normalize(name))}(?![a-z0-9])`, 'u').test(ingredient))) return schedule;
  }
  return null;
}

export function annotateDea(catalog, { schedules, overrides = [] }) {
  for (const override of overrides) {
    if (!override.ingredient || !DEA_SCHEDULES.includes(override.schedule) || !override.source || !override.reason) throw Error('Invalid reviewed DEA override');
  }
  for (const [name, expected] of Object.entries(KNOWN_CONTROLLED)) {
    const actual = scheduleFor({ name }, { schedules, overrides });
    if (actual !== expected) throw Error(`Known controlled ingredient ${name} unmatched or misclassified: expected ${expected}, got ${actual}`);
  }
  return { ...catalog, drugs: catalog.drugs.map(drug => ({ ...drug, deaSchedule: scheduleFor(drug, { schedules, overrides }) })) };
}

// #51: the reviewed controlled-name list. Each name cites its 21 CFR 1308.12-1308.15 paragraph; see the file's notes.
export const CONTROLLED_NAMES_PATH = new URL('../../agent-home/rx/dea-controlled-names.json', import.meta.url);
const CITATION = /^21 CFR 1308\.1[2-5]\([a-z]\)(\([0-9ivx]+\))*$/;
export function loadControlledNames(file = CONTROLLED_NAMES_PATH) {
  return validateControlledNames(JSON.parse(readFileSync(file, 'utf8')));
}
// #138: the same rules for the reviewed file and for a database catalog version's rows.
export function validateControlledNames(data) {
  if (data?.schemaVersion !== 1 || !Array.isArray(data.names) || !data.names.length) throw Error('Invalid DEA controlled-name list');
  const seen = new Set();
  return Object.freeze(data.names.map((entry) => {
    const name = normalize(entry?.name);
    if (!name || seen.has(name) || !DEA_SCHEDULES.includes(entry.schedule) || !CITATION.test(entry.citation ?? '') ||
      !['generic', 'brand'].includes(entry.kind)) throw Error(`Invalid DEA controlled-name entry: ${String(entry?.name).slice(0, 60)}`);
    seen.add(name);
    // Only letters block a match, so a name written straight against its strength ("Ketamine100mg/mL") still matches.
    return Object.freeze({ ...entry, pattern: new RegExp(`(?<!\\p{L})${escape(name)}(?!\\p{L})`, 'u') });
  }));
}
// #138: the active database catalog version's names when one is installed, else the reviewed file.
const controlledNames = perVersion((bundle) => (bundle ? validateControlledNames(bundle.controlledNames) : loadControlledNames()));

// K2 (#51): the DEA schedule of one medication entry, or null. The catalog section named by fdaReference is
// trusted; the entry's normalised name is also matched whole-word against the reviewed list, so a manual entry with no
// reference (or an unknown one) is still scheduled. Combination products and multiple matches take the most restrictive.
export function scheduleForEntry(entry, { catalog, names } = {}) {
  const found = [];
  if (entry?.fdaReference != null && catalog) found.push(scheduleFor(catalog.get(entry.fdaReference)));
  const name = normalize(entry?.name);
  for (const { pattern, schedule } of names ?? controlledNames()) if (pattern.test(name)) found.push(schedule);
  // Fail closed: a name with non-Latin letters could be a look-alike of any listed name, so it needs the strictest sign-off.
  // The store refuses to save such a name (lib/controlledSubstances.js normalizeNewMedications).
  if (hasNonLatinLetter(entry?.name)) found.push(DEA_SCHEDULES[0]);
  const known = found.filter(Boolean);
  return known.length ? DEA_SCHEDULES.find((schedule) => known.includes(schedule)) : null;
}
