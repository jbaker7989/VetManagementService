#!/usr/bin/env node
// Admin-only explicit collection export. No clinical values appear in logs or audit metadata.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, writeFile, rename, rm, rmdir } from 'node:fs/promises';
import { createStore } from '../lib/store.js';
import { readStorageConfig } from '../lib/storage/config.js';
import { selectAuthority } from '../lib/storage/select.js';
import { operatingMode } from '../lib/startupChecks.js';
import { createClinicIdentity } from '../lib/clinicIdentity.js';

// Writes beside the target and renames into place, so a reader never sees a partial file.
async function writeExport(file, rows, written) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
    written.push(file);
  } finally { await rm(temporary, { force: true }); }
}

// The directories mkdir -p would create for `dir`, deepest first: everything below its deepest existing ancestor.
// Only these are removed on failure (#238 AC2).
function missingDirectories(dir) {
  const missing = [];
  for (let current = dir; !existsSync(current); current = path.dirname(current)) {
    missing.push(current);
    if (path.dirname(current) === current) break;
  }
  return missing;
}

// Closed vocabulary only: never a path, message or value in the audit trail.
const failureReason = (error) => ['EACCES', 'EPERM', 'EROFS'].includes(error?.code) ? 'permission_denied' : 'storage_unavailable';

export function exportOptions(args, env = process.env) {
  const { values } = parseArgs({ args, options: {
    format: { type: 'string' }, out: { type: 'string' },
    'data-dir': { type: 'string', default: env.VET_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'agent-home', 'memory') },
  } });
  if (values.format !== 'json') throw new Error('--format json is required');
  const dataDir = path.resolve(values['data-dir']);
  // Default: a fresh git-ignored folder beside the snapshots, which already need the same protection.
  const out = values.out ? path.resolve(values.out)
    : path.join(dataDir, 'backups', 'exports', new Date().toISOString().replace(/[:.]/g, '-'));
  // Exports never land where the one-time legacy import reads collection JSON.
  if (out === dataDir) throw new Error('--out must not be the data directory');
  return { format: values.format, out, dataDir };
}

// Fixed, value-free refusals: never a path, host, URL or clinic identifier.
const refusal = (message, code) => Object.assign(new Error(message), { code, expose: true });
const unboundAuthority = () => refusal('Export refused: clinic storage is not bound to the configured clinic', 'CLINIC_BINDING_MISMATCH');

// #238: the backend and clinic this export must use, from the same settings the server reads (VET_STORAGE,
// DATABASE_URL, VET_MODE, VET_CLINIC_ID). Throws before any storage is touched. Decision D3 (plan.md): production
// exports SQLite only when VET_STORAGE=sqlite is explicit, so a shell missing the deployment's VET_STORAGE cannot
// silently read a historical SQLite file.
export function exportBackend(env = process.env) {
  const mode = operatingMode(env, { fallback: 'development' });
  const config = readStorageConfig(env);
  if (mode === 'production' && !String(env.VET_STORAGE ?? '').trim()) {
    throw refusal('Production export needs VET_STORAGE set to postgres or sqlite', 'EXPORT_STORAGE_UNSET');
  }
  let clinicId;
  try { clinicId = createClinicIdentity({ VET_CLINIC_ID: env.VET_CLINIC_ID }).clinicId; }
  catch { throw refusal('VET_CLINIC_ID must be a stable clinic identifier', 'EXPORT_CLINIC_INVALID'); }
  if (mode === 'production' && !clinicId) throw refusal('Production export needs VET_CLINIC_ID', 'EXPORT_CLINIC_REQUIRED');
  return { storage: config.storage, mode, clinicId, config };
}

// `loaders` is a test seam for selectAuthority (fake driver and adapter); production callers pass nothing.
export async function exportCollections({ dataDir, out }, { env = process.env, loaders } = {}) {
  const backend = exportBackend(env);
  // PostgreSQL: the configured authority. SQLite: undefined, so the store keeps its default SQLite authority.
  const authority = selectAuthority(backend.config, loaders);
  // Read-only from an existing authority: never create a database or run the legacy import here. On PostgreSQL
  // the SQLite path is never opened; ready() verifies migrations and never runs DDL.
  if (!authority && !existsSync(path.join(dataDir, 'vetscribe.sqlite'))) throw new Error('No clinic database in the data directory');
  // V-8: the store migrates a legacy .clinic-id marker into the authority's binding (a write) and renames it. Export
  // is read-only, so a marker of any kind refuses before any storage is opened; starting the server migrates it.
  if (await lstat(path.join(dataDir, '.clinic-id')).then(() => true, (error) => error.code !== 'ENOENT')) throw unboundAuthority();
  const store = createStore({ patientsPath: path.join(dataDir, 'patients.json'), visitsPath: path.join(dataDir, 'visits.json'), authority });
  try {
    try { await store.checkReady(); } catch (error) {
      // A driver error can carry the connection string or host: the cause is dropped, not attached.
      if (authority) throw refusal('Export refused: clinic storage is not ready', 'EXPORT_STORAGE_UNREADY');
      throw error;
    }
    const { authorityClinicId } = await store.getClinicBinding();
    // Verified, never created: export does not bind an unbound authority (binding is a write).
    if (backend.clinicId && authorityClinicId !== backend.clinicId) {
      throw unboundAuthority();
    }
    // One read transaction for both collections (PostgreSQL: REPEATABLE READ READ ONLY).
    const state = await store.readState();
    const counts = { patientCount: state.patients.length, visitCount: state.visits.length };
    const actor = { type: 'system', id: 'export-cli', role: 'service', clinicId: authorityClinicId };
    const created = missingDirectories(out);
    const written = [];
    const discard = async () => {
      for (const file of written) await rm(file, { force: true });
      // Deepest first, and only while empty: rmdir refuses a directory that holds anything else, and the walk
      // stops there, so an existing ancestor or a directory with unrelated content is never removed.
      for (const directory of created) {
        try { await rmdir(directory); } catch (error) { if (error.code !== 'ENOENT') break; }
      }
    };
    try {
      await mkdir(out, { recursive: true, mode: 0o700 });
      await writeExport(path.join(out, 'patients.json'), state.patients, written);
      await writeExport(path.join(out, 'visits.json'), state.visits, written);
    } catch (error) {
      await discard();
      await store.appendAuditEvent({ action: 'data.exported', outcome: 'failure', actor,
        metadata: { format: 'json', reason: failureReason(error) } });
      throw error;
    }
    // Success is recorded only once both files exist. If that evidence cannot commit, no unaudited
    // clinical bytes are left behind.
    try {
      await store.appendAuditEvent({ action: 'data.exported', outcome: 'success', actor, metadata: { ...counts, format: 'json' } });
    } catch (error) {
      await discard();
      throw error;
    }
    return counts;
  } finally { await store.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const counts = await exportCollections(exportOptions(process.argv.slice(2)));
    console.log(`Exported ${counts.patientCount} patients and ${counts.visitCount} visits (data.exported).`);
  } catch {
    console.error('Export failed. Usage: npm run export -- --format json [--out <dir>] [--data-dir <dir>]');
    process.exitCode = 1;
  }
}
