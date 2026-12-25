// Catalog freshness is based on the eCFR edition date, never build/fetch time.
import { readFileSync } from 'node:fs';
import { databaseCatalogOrNull } from './activeCatalog.js';
const MANIFEST = new URL('../../agent-home/rx/catalog-manifest.json', import.meta.url);
// #138: the active database version's manifest when installed (throws in database mode without one), else the file.
export const readCatalogManifest = () => databaseCatalogOrNull()?.manifest ?? JSON.parse(readFileSync(MANIFEST, 'utf8'));
export const CATALOG_EXPIRED = 'The FDA drug catalog is out of date';
export function catalogAgeConfig(env = process.env) {
  const whole = (key, fallback) => {
    const value = env[key] ?? String(fallback);
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${key} must be a positive whole number`);
    return Number(value);
  };
  const warnDays = whole('RX_CATALOG_WARN_DAYS', 190);
  const blockDays = whole('RX_CATALOG_BLOCK_DAYS', 365);
  if (warnDays >= blockDays) throw new Error('RX_CATALOG_WARN_DAYS must be below RX_CATALOG_BLOCK_DAYS');
  return { warnDays, blockDays };
}
export function catalogAge({ manifest, now = () => Date.now(), warnDays = 190, blockDays = 365 }) {
  const asOf = manifest?.sources?.ecfr?.asOf;
  const date = typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? Date.parse(`${asOf}T00:00:00Z`) : NaN;
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0,10) !== asOf) throw new Error('FDA catalog eCFR asOf must be a valid ISO date');
  const current = new Date(now());
  if (!Number.isFinite(current.getTime())) throw new Error('FDA catalog clock must return a valid date');
  const today = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
  const ageDays = Math.max(0, Math.floor((today - date) / 86400000));
  return { version: manifest.catalogVersion, asOf, ageDays, stale: ageDays > warnDays, blocked: ageDays > blockDays };
}
export const catalogWarning = ({ ageDays, asOf }) => `The FDA drug catalog is ${ageDays} days old (from ${asOf}). The scheduled update may have failed. Check with your administrator.`;
export const catalogResponse = ({ blocked: _blocked, ...catalog }) => catalog;
export const withCatalogWarning = (answer, catalog) => catalog.stale && !answer.includes(catalogWarning(catalog)) ? `${catalogWarning(catalog)}\n\n${answer}` : answer;
