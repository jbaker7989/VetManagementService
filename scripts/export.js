#!/usr/bin/env node
// Admin-only explicit collection export. No clinical values appear in logs or audit metadata.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { createStore } from '../lib/store.js';

async function writeExport(file, rows) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }); }
}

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

export async function exportCollections({ dataDir, out }) {
  // Read-only from an existing authority: never create a database or run the legacy import here.
  if (!existsSync(path.join(dataDir, 'vetscribe.sqlite'))) throw new Error('No clinic database in the data directory');
  const store = createStore({ patientsPath: path.join(dataDir, 'patients.json'), visitsPath: path.join(dataDir, 'visits.json') });
  try {
    await store.checkReady();
    const { authorityClinicId } = await store.getClinicBinding();
    const state = await store.readState();
    const counts = { patientCount: state.patients.length, visitCount: state.visits.length };
    // Commit count-only evidence before emitting any clinical bytes; records are read-only.
    await store.appendAuditEvent({ action: 'data.exported', outcome: 'success',
      actor: { type: 'system', id: 'export-cli', role: 'service', clinicId: authorityClinicId },
      metadata: { ...counts, format: 'json' } });
    await mkdir(out, { recursive: true, mode: 0o700 });
    await writeExport(path.join(out, 'patients.json'), state.patients);
    await writeExport(path.join(out, 'visits.json'), state.visits);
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
