// Pure catalog-change matching. This module never mutates a prescription.
import { readFileSync } from 'node:fs';
import { databaseCatalogOrNull } from './rx/activeCatalog.js';
export const normalisePrescriber = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
export const normaliseCfr = value => String(value ?? '').trim().replace(/^(?:21\s*CFR\s*)?§?\s*/i, '').toLowerCase();
export function catalogFlagsConfig(env = process.env) {
  const value = env.RX_ACTIVE_PRESCRIPTION_DAYS ?? '180';
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('RX_ACTIVE_PRESCRIPTION_DAYS must be a positive whole number');
  return { activeDays: Number(value) };
}
// #138: #103 flags read the active database version's reviewed diff and catalog when installed.
export function readCatalogFlagsDiff() {
  const bundle = databaseCatalogOrNull();
  if (bundle) return bundle.diff ?? null;
  try { return JSON.parse(readFileSync(new URL('../agent-home/rx/catalog-diff.json', import.meta.url), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
export const readFlagsCatalog = () => databaseCatalogOrNull()?.catalog ?? JSON.parse(readFileSync(new URL('../agent-home/rx/fda-approved-drugs.json', import.meta.url), 'utf8'));
export function matchingCatalogDiff(diff, catalogVersion) {
  return typeof catalogVersion === 'string' && catalogVersion.length > 0 && diff?.catalogVersion === catalogVersion;
}
export function validateCatalogFlagsDiff(diff) {
  if (!['withdrawn', 'removed', 'changed'].every(key => Array.isArray(diff?.[key])) ||
      [...diff.withdrawn, ...diff.removed].some(cfr => typeof cfr !== 'string' || !cfr.trim()) ||
      diff.changed.some(entry => !entry || typeof entry.cfr !== 'string' || !entry.cfr.trim() || !entry.fields || typeof entry.fields !== 'object') ||
      (Object.hasOwn(diff, 'removedDrugs') && (!Array.isArray(diff.removedDrugs) || diff.removedDrugs.some(entry =>
        !entry || Array.isArray(entry) || typeof entry.cfr !== 'string' || !entry.cfr.trim() || typeof entry.name !== 'string' || !entry.name.trim())))) {
    throw new Error('Invalid catalog diff for prescription flags');
  }
}
export function detectCatalogFlags({ patients, visits, catalog, diff, catalogVersion, activeDays = 180, now = () => Date.now() }) {
  if (!matchingCatalogDiff(diff, catalogVersion)) return [];
  validateCatalogFlagsDiff(diff);
  const affected = new Map();
  for (const { cfr, fields } of diff.changed ?? []) {
    if (['species', 'prescriptionOnly', 'text'].some(field => Array.isArray(fields) ? fields.includes(field) : Object.hasOwn(fields ?? {}, field))) affected.set(normaliseCfr(cfr), { cfr, change: 'label-changed' });
  }
  for (const cfr of diff.removed ?? []) affected.set(normaliseCfr(cfr), { cfr, change: 'removed' });
  for (const cfr of diff.withdrawn ?? []) affected.set(normaliseCfr(cfr), { cfr, change: 'withdrawn' });
  const names = new Map();
  // Removed sections no longer exist in the running catalog. K2 retains their previous names.
  // Older diffs omit removedDrugs; those sections can still match by a stored FDA reference.
  for (const drug of [...catalog.drugs, ...(diff.removedDrugs ?? [])]) {
    for (const name of [drug.name, ...(drug.tradeNames ?? []), drug.tradeName].filter(value => typeof value === 'string' && value.trim())) {
      const key = name.trim().toLowerCase();
      if (!names.has(key)) names.set(key, []);
      names.get(key).push(normaliseCfr(drug.cfr));
    }
  }
  const alive = new Set(patients.filter(patient => patient.isActive !== false).map(patient => patient.id));
  const current = Number(new Date(now()));
  const cutoff = current - activeDays * 86400000;
  const flags = [];
  for (const visit of visits) {
    if (!alive.has(visit.patientId)) continue;
    (visit.medications ?? []).forEach((medication, medicationIndex) => {
      const date = Date.parse(medication.prescribedAt);
      if (visit.status === 'closed' && !(Number.isFinite(date) && date >= cutoff && date <= current)) return;
      const direct = typeof medication.fdaReference === 'string' && medication.fdaReference.trim().length > 0;
      const keys = direct ? [normaliseCfr(medication.fdaReference)] : names.get(String(medication.name ?? '').trim().toLowerCase()) ?? [];
      // Exact name ambiguity is retained as possible, but only once for each affected CFR.
      for (const key of new Set(keys)) {
        const change = affected.get(key);
        if (change) flags.push({ catalogVersion, patientId: visit.patientId, visitId: visit.id, medicationIndex,
          ...change, confidence: direct ? 'confirmed' : 'possible', prescribedBy: medication.prescribedBy ?? null });
      }
    });
  }
  return flags;
}
