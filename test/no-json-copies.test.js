import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createStore } from '../lib/store.js';
import { DatabaseSync } from 'node:sqlite';
const run = promisify(execFile);

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'db04-'));
  const open = () => createStore({ patientsPath: path.join(dir, 'patients.json'), visitsPath: path.join(dir, 'visits.json') });
  const store = open();
  t.after(async () => { await store.close(); await rm(dir, { recursive: true, force: true }); });
  return { dir, store, open };
}

test('#137 unit: export validates explicit JSON format and rejects unknown options', async () => {
  const { exportOptions } = await import('../scripts/export.js');
  assert.throws(() => exportOptions([]), /format/);
  assert.throws(() => exportOptions(['--format', 'csv']), /format/);
  assert.throws(() => exportOptions(['--format', 'json', '--unknown']), /Unknown/);
  assert.equal(exportOptions(['--format', 'json']).format, 'json');
});

test('#137 integration: collection JSON is never created or repaired after writes or restart', async t => {
  const { dir, store, open } = await fixture(t);
  const patient = await store.upsertPatient({ name: 'Synthetic', species: 'cat' });
  await store.upsertVisit({ patientId: patient.id });
  for (const name of ['patients.json', 'visits.json']) assert.equal(existsSync(path.join(dir, name)), false, name);
  await store.close();
  const reopened = open();
  try { await reopened.checkReady(); assert.equal((await reopened.listPatients()).length, 1); }
  finally { await reopened.close(); }
  for (const name of ['patients.json', 'visits.json']) assert.equal(existsSync(path.join(dir, name)), false, name);
});

// #209: the store never reads a legacy marker; only the explicit import binds from it, and a mismatch is refused.
test('#137/#209 integration: a legacy clinic marker is ignored by the store; the explicit import binds it once and refuses a mismatch', async t => {
  const { dir, store, open } = await fixture(t);
  const marker = path.join(dir, '.clinic-id');
  await writeFile(marker, 'north\n');
  assert.deepEqual(await store.getClinicBinding(), { markerClinicId: null, authorityClinicId: null, bound: false });
  await store.checkReady();
  assert.equal(await readFile(marker, 'utf8'), 'north\n', 'startup neither reads nor renames the marker');
  await writeFile(path.join(dir, 'patients.json'), '[]');
  await writeFile(path.join(dir, 'visits.json'), '[]');
  const { readLegacySource } = await import('../lib/storage/legacyImport.js');
  assert.equal((await store.importLegacyJson(await readLegacySource(dir))).outcome, 'imported');
  assert.deepEqual(await store.getClinicBinding(), { markerClinicId: null, authorityClinicId: 'north', bound: true });
  await store.close();
  await writeFile(marker, 'south\n');
  const reopened = open();
  try {
    await reopened.checkReady(); // a changed marker no longer affects readiness
    await assert.rejects(reopened.importLegacyJson(await readLegacySource(dir)), { code: 'CLINIC_MISMATCH' });
    assert.equal((await reopened.getClinicBinding()).authorityClinicId, 'north');
  } finally { await reopened.close(); }
  assert.equal(existsSync(`${marker}.migrated`), false);
});

test('#137 e2e: npm export reads authority without changing rows and audits counts', async t => {
  const { dir, store, open } = await fixture(t);
  await store.bindClinic('north');
  const patient = await store.upsertPatient({ name: 'Synthetic', species: 'cat' });
  await store.upsertVisit({ patientId: patient.id });
  const before = await store.readState();
  await store.close();
  const out = path.join(dir, 'export');
  await run('npm', ['run', 'export', '--', '--format', 'json', '--data-dir', dir, '--out', out]);
  assert.deepEqual(JSON.parse(await readFile(path.join(out, 'patients.json'), 'utf8')), before.patients);
  assert.deepEqual(JSON.parse(await readFile(path.join(out, 'visits.json'), 'utf8')), before.visits);
  const reopened = open();
  try {
    assert.deepEqual(await reopened.readState(), before);
    const [event] = await reopened.listAuditEvents({ action: 'data.exported' });
    assert.deepEqual(event.metadata, { patientCount: 1, visitCount: 1, format: 'json' });
    assert.equal(event.clinicId, 'north');
    assert.equal(event.actor.id, 'export-cli');
    assert.equal(existsSync(path.join(dir, '.clinic-id')), false);
  } finally { await reopened.close(); }
});

test('#137 integration: SQL cannot delete, rename or replace an existing clinic binding', async t => {
  const { dir, store } = await fixture(t);
  await store.bindClinic('north');
  const db = new DatabaseSync(path.join(dir, 'vetscribe.sqlite'));
  try {
    assert.equal(db.prepare("UPDATE meta SET value = 'north' WHERE key = 'clinic_id'").run().changes, 0);
    for (const sql of ["DELETE FROM meta WHERE key = 'clinic_id'",
      "UPDATE meta SET key = 'other' WHERE key = 'clinic_id'",
      "INSERT OR REPLACE INTO meta (key, value) VALUES ('clinic_id', 'south')"]) {
      assert.throws(() => db.exec(sql), /write-once/);
    }
    assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'clinic_id'").get().value, 'north');
  } finally { db.close(); }
});

test('#137 integration: export refuses to emit files when audit commit fails', async t => {
  const { exportCollections } = await import('../scripts/export.js');
  const { dir, store } = await fixture(t);
  await store.upsertPatient({ name: 'Synthetic', species: 'cat' });
  const db = new DatabaseSync(path.join(dir, 'vetscribe.sqlite'));
  db.exec("CREATE TRIGGER reject_export BEFORE INSERT ON audit_events WHEN NEW.action = 'data.exported' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  db.close();
  const out = path.join(dir, 'refused');
  await assert.rejects(exportCollections({ dataDir: dir, out }));
  assert.equal(existsSync(out), false);
  assert.equal((await store.listPatients()).length, 1);
});

test('#137 unit: export defaults to a git-ignored backups/exports folder and refuses the data directory as output', () => {
  return import('../scripts/export.js').then(({ exportOptions }) => {
    const dataDir = path.resolve('/srv/clinic-memory');
    const { out } = exportOptions(['--format', 'json', '--data-dir', dataDir], {});
    assert.equal(path.dirname(out), path.join(dataDir, 'backups', 'exports'));
    assert.match(path.basename(out), /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/);
    assert.throws(() => exportOptions(['--format', 'json', '--data-dir', dataDir, '--out', dataDir], {}), /data directory/);
    assert.throws(() => exportOptions(['--format', 'json', '--data-dir', dataDir, '--out', `${dataDir}/`], {}), /data directory/);
  });
});

test('#137 integration: export refuses a data directory with no clinic database and creates nothing', async () => {
  const { exportCollections } = await import('../scripts/export.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'db04-missing-'));
  try {
    const out = path.join(dir, 'out');
    await assert.rejects(exportCollections({ dataDir: dir, out }), /database/);
    assert.equal(existsSync(path.join(dir, 'vetscribe.sqlite')), false);
    assert.equal(existsSync(out), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('#137 integration: an unwritable --out leaves no files, audits a failed export with a closed reason and exits non-zero',
  { skip: process.getuid?.() === 0 && 'root ignores directory permissions' }, async t => {
  const { exportCollections } = await import('../scripts/export.js');
  const { dir, store } = await fixture(t);
  await store.upsertPatient({ name: 'Synthetic', species: 'cat' });
  const out = path.join(dir, 'locked');
  await mkdir(out, { mode: 0o500 });
  t.after(() => chmod(out, 0o700).catch(() => {}));
  await assert.rejects(exportCollections({ dataDir: dir, out }));
  await assert.rejects(run('npm', ['run', 'export', '--', '--format', 'json', '--data-dir', dir, '--out', out]), (error) => error.code === 1);
  assert.deepEqual(await readdir(out), []);
  const events = await store.listAuditEvents({ action: 'data.exported' });
  assert.equal(events.length, 2);
  for (const event of events) {
    assert.equal(event.outcome, 'failure');
    assert.deepEqual(event.metadata, { format: 'json', reason: 'permission_denied' });
    assert.doesNotMatch(JSON.stringify(event), /locked|Synthetic|db04-/);
  }
});
