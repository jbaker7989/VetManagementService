// Ingredient scheduling from numbered substance entries, never from exception prose.
// Concentration/formulation exemptions require review; the most restrictive match wins.
import { decode } from './ecfrParser.js';

export const DEA_SCHEDULES = Object.freeze(['II', 'III', 'IV', 'V']);
export const KNOWN_CONTROLLED = Object.freeze({
  butorphanol: 'IV', ketamine: 'III', phenobarbital: 'IV', tramadol: 'IV',
  buprenorphine: 'III', diazepam: 'IV', midazolam: 'IV', pentobarbital: 'II',
  hydromorphone: 'II', fentanyl: 'II', tiletamine: 'III', zolazepam: 'III',
});
const plain = (xml) => decode(xml.replace(/<[^>]+>/g, '')).replace(/\s+/gu, ' ').trim();
const normalize = (text) => String(text ?? '').toLowerCase().replace(/\s+/gu, ' ').trim();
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

// K2 (#51): the DEA schedule of one medication entry, or null. The catalog section named by fdaReference is
// trusted; the entry's name is also matched whole-word against KNOWN_CONTROLLED, so a manual entry with no
// reference (or an unknown one) is still scheduled. The most restrictive of the two wins.
const KNOWN_PATTERNS = Object.entries(KNOWN_CONTROLLED).map(([name, schedule]) => [new RegExp(`(?<![a-z0-9])${escape(name)}(?![a-z0-9])`, 'u'), schedule]);
export function scheduleForEntry(entry, { catalog } = {}) {
  const found = [];
  if (entry?.fdaReference != null && catalog) found.push(scheduleFor(catalog.get(entry.fdaReference)));
  const name = normalize(entry?.name);
  for (const [pattern, schedule] of KNOWN_PATTERNS) if (pattern.test(name)) found.push(schedule);
  const known = found.filter(Boolean);
  return known.length ? DEA_SCHEDULES.find((schedule) => known.includes(schedule)) : null;
}
