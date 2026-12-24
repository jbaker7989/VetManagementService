// #51 MA-09 fixes after review: the reviewed controlled-name list (checked against the bundled 21 CFR 1308 text),
// name normalisation at the store boundary, and quantity/units given together on every entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONTROLLED_NAMES_PATH, hasNonLatinLetter, loadControlledNames, normalizeMedicationName, parseDeaSchedules, scheduleFor, scheduleForEntry } from '../lib/rx/dea.js';
import { createTempStore } from './helpers/app.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { AUTHORITY_FILE } from '../lib/store.js';

const xml = readFileSync(new URL('./fixtures/dea-part1308.xml', import.meta.url), 'utf8');
const schedules = parseDeaSchedules(xml);
const overrides = JSON.parse(readFileSync(new URL('../agent-home/rx/dea-overrides.json', import.meta.url), 'utf8')).overrides;
const list = JSON.parse(readFileSync(CONTROLLED_NAMES_PATH, 'utf8'));
const names = loadControlledNames();

test('unit: every generic name in the list has the schedule its own 21 CFR 1308 entry gives it', () => {
  const generics = names.filter((entry) => entry.kind === 'generic');
  assert.ok(generics.length >= 40);
  for (const entry of generics) {
    const parsed = scheduleFor({ name: entry.cfrName ?? entry.name }, { schedules, overrides });
    assert.equal(parsed, entry.schedule, `${entry.name} (${entry.citation})`);
    const section = { II: '1308.12', III: '1308.13', IV: '1308.14', V: '1308.15' }[entry.schedule];
    assert.ok(entry.citation.startsWith(`21 CFR ${section}(`), `${entry.name} cites ${entry.citation}`);
  }
});

test('unit: every brand names listed ingredients, and its schedule is cited from the right section', () => {
  const generic = new Map(names.filter((entry) => entry.kind === 'generic').map((entry) => [entry.name, entry]));
  for (const brand of names.filter((entry) => entry.kind === 'brand')) {
    assert.ok(brand.ingredients.some((ingredient) => generic.has(ingredient)), brand.name);
    for (const ingredient of brand.ingredients) assert.ok(generic.has(ingredient) || ['phenytoin', 'homatropine'].includes(ingredient), `${brand.name}: ${ingredient}`);
    const section = { II: '1308.12', III: '1308.13', IV: '1308.14', V: '1308.15' }[brand.schedule];
    assert.ok(brand.citation.startsWith(`21 CFR ${section}(`), `${brand.name} cites ${brand.citation}`);
  }
});

test('unit: the drugs from review resolve, excluded names do not, and combinations take the most restrictive', () => {
  const expected = {
    morphine: 'II', methadone: 'II', oxycodone: 'II', hydrocodone: 'II', meperidine: 'II', carfentanil: 'II', etorphine: 'II',
    sufentanil: 'II', alfaxalone: 'IV', alprazolam: 'IV', lorazepam: 'IV', clorazepate: 'IV', pregabalin: 'V', testosterone: 'III',
    boldenone: 'III', stanozolol: 'III', trenbolone: 'III', Telazol: 'III', Euthasol: 'III', Simbadol: 'III', Torbugesic: 'IV', Alfaxan: 'IV',
  };
  for (const [name, schedule] of Object.entries(expected)) assert.equal(scheduleForEntry({ name }), schedule, name);
  for (const excluded of list.excluded) assert.equal(scheduleForEntry({ name: excluded.name }), null, excluded.name);
  assert.equal(scheduleForEntry({ name: 'Euthasol (pentobarbital sodium, phenytoin sodium)' }), 'II');
  assert.equal(scheduleForEntry({ name: 'Methyltestosterone' }), 'III');
  assert.equal(scheduleForEntry({ name: 'Hydromorphone' }), 'II');
  assert.equal(scheduleForEntry({ name: 'Nalbuphine' }), null);
  assert.equal(scheduleForEntry({ name: 'MORPHINE' }), 'II');
  assert.equal(scheduleForEntry({ name: 'Ｍｏｒｐｈｉｎｅ' }), 'II', 'fullwidth letters fold under NFKC');
});

test('unit: medication names are normalised (NFKC, format characters removed, whitespace collapsed)', () => {
  assert.equal(normalizeMedicationName(' Bupre​nor­phine ⁠ 0.3\tmg '), 'Buprenorphine 0.3 mg');
  assert.equal(normalizeMedicationName('​‍﻿'), '');
  assert.equal(normalizeMedicationName('ﬁnal'), 'final');
  assert.equal(normalizeMedicationName('Mórphine Morphıne Ke\u0301tamine'), 'Morphine Morphine Ketamine');
});

test('unit: non-Latin letters fail closed to C-II, letter-digit joins still match, codeine and new brands are listed', () => {
  assert.equal(hasNonLatinLetter('M\u043erphine'), true, 'Cyrillic o');
  assert.equal(hasNonLatinLetter('\u039corphine'), true, 'Greek capital mu');
  assert.equal(hasNonLatinLetter('Morphine 10 mg/mL'), false);
  assert.equal(scheduleForEntry({ name: 'Ket\u0430mine' }), 'II');
  assert.equal(scheduleForEntry({ name: 'Carpr\u043efen' }), 'II', 'any non-Latin name fails closed, not only look-alikes of listed names');
  assert.equal(scheduleForEntry({ name: 'Ketamine100mg/mL' }), 'III');
  assert.equal(scheduleForEntry({ name: '0.5Butorphanol' }), 'IV');
  assert.equal(scheduleForEntry({ name: 'Notbuprenorphine' }), null, 'letters still block a match');
  assert.equal(scheduleForEntry({ name: 'Codeine phosphate' }), 'II');
  assert.equal(scheduleForEntry({ name: 'Acetaminophen and codeine' }), 'II', 'conservative: combinations are C-II');
  assert.deepEqual(['Zorbium', 'Tussigon', 'Somnasol'].map((name) => scheduleForEntry({ name })), ['III', 'II', 'III']);
});

test('unit: a micro sign in a unit becomes mcg, a scheduled drug written with µg is still scheduled, and a look-alike mu is refused', () => {
  assert.equal(normalizeMedicationName('Fentanyl patch 25 \u00b5g/h'), 'Fentanyl patch 25 mcg/h');
  assert.equal(normalizeMedicationName('Dexmedetomidine 0.5\u03bcg/kg'), 'Dexmedetomidine 0.5mcg/kg');
  assert.equal(normalizeMedicationName('Buprenorphine 20 \u00b5L'), 'Buprenorphine 20 mcL');
  assert.equal(hasNonLatinLetter('Fentanyl patch 25 \u00b5g/h'), false);
  assert.equal(scheduleForEntry({ name: 'Fentanyl patch 25 \u00b5g/h' }), 'II');
  assert.equal(scheduleForEntry({ name: 'Buprenorphine 10\u00b5g/kg' }), 'III');
  assert.equal(scheduleForEntry({ name: 'Dexmedetomidine 0.5 \u00b5g/kg' }), null);
  assert.equal(hasNonLatinLetter('B\u03bcprenorphine'), true, 'a mu inside a word is not a unit');
  assert.equal(scheduleForEntry({ name: 'B\u00b5prenorphine' }), 'II', 'and it fails closed');
});

test('unit: the shared schema refuses a medication name with non-Latin letters', async () => {
  const { visitFields } = await import('../lib/schema.js');
  const { z } = await import('zod');
  const base = { dosage: '1 mg', frequency: 'daily', route: 'oral', instructions: 'x' };
  assert.equal(z.object(visitFields).safeParse({ medications: [{ ...base, name: 'Mórphine' }] }).success, true, 'accents are folded, not refused');
  assert.equal(z.object(visitFields).safeParse({ medications: [{ ...base, name: 'M\u043erphine' }] }).success, false);
});

test('unit: the list loader refuses an unsourced or invalid entry', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dea-names-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'names.json');
  for (const bad of [
    { name: 'x', kind: 'generic', schedule: 'II' },
    { name: 'x', kind: 'generic', schedule: 'II', citation: 'somewhere' },
    { name: 'x', kind: 'generic', schedule: 'I', citation: '21 CFR 1308.12(c)(1)' },
    { name: '', kind: 'generic', schedule: 'II', citation: '21 CFR 1308.12(c)(1)' },
  ]) {
    await writeFile(file, JSON.stringify({ schemaVersion: 1, names: [bad] }));
    assert.throws(() => loadControlledNames(file), /Invalid DEA controlled-name/, JSON.stringify(bad));
  }
});

test('integration: a direct write normalises the name, an empty name is refused, and the log records the normalised name', async (t) => {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'cs-names-'));
  t.after(() => rm(rosterDir, { recursive: true, force: true }));
  await writeFile(path.join(rosterDir, 'vets.json'), JSON.stringify([{ id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' }]));
  const f = await createTempStore({
    patients: [{ id: 'p1', name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }],
    visits: [{ id: 'visit', patientId: 'p1', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
    storeOptions: { veterinarians: createVeterinarianRoster({ path: path.join(rosterDir, 'vets.json') }) },
  });
  t.after(() => f.close());
  await f.store.bindClinic('north');
  const base = { dosage: '1 mg', frequency: 'daily', route: 'oral', instructions: 'x' };
  const reviewer = { type: 'staff', id: 'vet', clinicId: 'north', role: 'veterinarian' };
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...base, name: '​ ­' }] }, { source: 'ui', reviewer }), /medication name is empty/);
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...base, name: 'Carprofen', quantityDispensed: 10 }] }, { source: 'ui', reviewer }), /quantityDispensed and quantityUnits together/);
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...base, name: 'Carprofen', quantityUnits: 'tablets' }] }, { source: 'ui', reviewer }), /quantityDispensed and quantityUnits together/);
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...base, name: 'Mor​phine' }] }, { source: 'ui', reviewer }), /"Morphine" \(C-II\) needs prescriber-only approval/);
  const approved = { source: 'ui', reviewer, controlledApproval: { prescriberOnly: true, prescribedBy: 'Dr. Priya Nair', approvedBy: 'vet' } };
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...base, name: 'M\u043erphine', quantityDispensed: 1, quantityUnits: 'mL' }] }, approved),
    /contains letters outside the Latin script.*Nothing was saved/, 'refused even with full prescriber approval');
  assert.match(await f.store.prescriptionProblem({ id: 'visit', medications: [{ ...base, name: 'Carpr\u043efen' }] }), /outside the Latin script/);
  assert.deepEqual((await f.store.listVisits())[0].medications, []);
  await f.store.upsertVisit({ id: 'visit', medications: [{ ...base, name: 'Meth​adone 10 mg', quantityDispensed: 5, quantityUnits: 'tablets' }] },
    { source: 'ui', reviewer, controlledApproval: { prescriberOnly: true, prescribedBy: 'Dr. Priya Nair', approvedBy: 'vet' } });
  const [saved] = (await f.store.listVisits())[0].medications;
  assert.equal(saved.name, 'Methadone 10 mg');
  assert.equal(saved.deaSchedule, 'II');
  const db = new DatabaseSync(path.join(f.directory, 'memory', AUTHORITY_FILE));
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT drug_name FROM controlled_substance_log').get().drug_name, 'Methadone 10 mg');
});
