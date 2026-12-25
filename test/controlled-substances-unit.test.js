// #51 MA-09 unit tests: DEA roster rules, schedule resolution, sign-off predicate, per-entry rules,
// the log hash chain, export query validation and CSV escaping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createVeterinarianRoster, isValidDeaNumber, deaRegistrationProblem } from '../lib/veterinarians.js';
import { scheduleForEntry } from '../lib/rx/dea.js';
import { needsPrescriberSignOff, prescriberRequirement } from '../lib/prescriberGate.js';
import { SERVER_SET_FIELDS, withoutServerFields } from '../lib/prescriptions.js';
import { createDrugCatalog } from '../lib/rx/drugCatalog.js';
import { visitFields } from '../lib/schema.js';
import { z } from 'zod';
import {
  GENESIS_HASH, controlledEntryProblems, controlledLogHash, verifyControlledLogChain,
  parseControlledExportQuery, controlledLogCsv,
} from '../lib/controlledSubstances.js';

const catalog = createDrugCatalog();
const vet = { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2030-01-31' };

test('unit AC1: DEA number format and check digit', () => {
  for (const good of ['AN1234563', 'AR7654329', 'BO1111119', 'FN9000009']) assert.equal(isValidDeaNumber(good), true, good);
  for (const bad of ['AN1234564', 'an1234563', 'A1234563', 'AN123456', 'AN12345633', '1N1234563', '', null, 42]) {
    assert.equal(isValidDeaNumber(bad), false, String(bad));
  }
});

test('unit AC1: roster requires both DEA fields or neither, valid number and real date', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dea-roster-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'vets.json');
  const load = async (rows) => { await writeFile(file, JSON.stringify(rows)); return createVeterinarianRoster({ path: file }).list(); };
  assert.equal((await load([vet]))[0].deaRegistration, 'AN1234563');
  assert.equal((await load([{ id: 'v2', name: 'Dr. No DEA' }])).length, 1);
  for (const bad of [
    { ...vet, deaExpiresAt: undefined }, { ...vet, deaRegistration: undefined }, { ...vet, deaRegistration: 'AN1234564' },
    { ...vet, deaExpiresAt: '2030-02-30' }, { ...vet, deaExpiresAt: '31/01/2030' },
  ]) await assert.rejects(load([bad]), { message: /Invalid veterinarian roster/ }, JSON.stringify(bad));
});

test('unit AC1: missing and expired registrations are refused with clear reasons', () => {
  assert.equal(deaRegistrationProblem(vet, '2030-01-31'), null);
  assert.match(deaRegistrationProblem(vet, '2030-02-01'), /DEA registration expired on 2030-01-31/);
  assert.match(deaRegistrationProblem({ name: 'Dr. X' }, '2026-12-24'), /Dr\. X has no DEA registration on the clinic roster/);
  assert.match(deaRegistrationProblem(null, '2026-12-24'), /no DEA registration/);
});

test('unit AC5: schedule resolves from catalog reference or a whole-word manual name', () => {
  assert.equal(scheduleForEntry({ name: 'Butorphanol tablets', fdaReference: '21 CFR 520.246' }, { catalog }), 'IV');
  assert.equal(scheduleForEntry({ name: 'buprenorphine 0.3 mg/mL' }, { catalog }), 'III');
  assert.equal(scheduleForEntry({ name: 'Fentanyl patch' }, { catalog }), 'II');
  assert.equal(scheduleForEntry({ name: 'Notbuprenorphine' }, { catalog }), null);
  assert.equal(scheduleForEntry({ name: 'Carprofen' }, { catalog }), null);
  assert.equal(scheduleForEntry({ name: 'Carprofen', fdaReference: '21 CFR 520.304' }, { catalog }), null);
  // A forged or unknown reference cannot hide a scheduled name.
  assert.equal(scheduleForEntry({ name: 'Ketamine', fdaReference: '21 CFR 999.999' }, { catalog }), 'III');
});

test('unit AC5: manual buprenorphine with no fdaReference needs prescriber sign-off', () => {
  const scheduleOf = (entry) => scheduleForEntry(entry, { catalog });
  assert.equal(needsPrescriberSignOff({ name: 'Buprenorphine' }, { scheduleOf }), true);
  assert.equal(needsPrescriberSignOff({ name: 'Carprofen', fdaReference: '21 CFR 520.304' }, { scheduleOf }), true);
  assert.equal(needsPrescriberSignOff({ name: 'Ear cleaner' }, { scheduleOf }), true, 'MA-23: every medication entry');
  const requirement = prescriberRequirement({ medications: [{ name: 'Buprenorphine' }], assignedVeterinarian: vet.name }, { roster: [vet], scheduleOf });
  assert.deepEqual(requirement, { required: true, prescribedBy: vet.name, staffId: 'vet', reason: null });
  assert.equal(prescriberRequirement({ medications: [{ name: 'Ear cleaner' }] }, { roster: [vet], scheduleOf }).required, true);
});

test('unit AC2: DEA fields are server-set and quantity fields are in the shared schema', () => {
  assert.ok(SERVER_SET_FIELDS.includes('deaSchedule') && SERVER_SET_FIELDS.includes('deaRegistration'));
  assert.deepEqual(withoutServerFields([{ name: 'x', deaSchedule: 'V', deaRegistration: 'AN1234563', quantityDispensed: 1 }]), [{ name: 'x', quantityDispensed: 1 }]);
  const entry = z.object(visitFields).shape.medications.unwrap().element;
  const base = { name: 'Buprenorphine', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'x' };
  assert.equal(entry.safeParse({ ...base, quantityDispensed: 10, quantityUnits: 'mL' }).success, true);
  for (const bad of [{ quantityDispensed: 0 }, { quantityDispensed: 10001 }, { quantityDispensed: '10' }, { quantityUnits: 'boxes' }]) {
    assert.equal(entry.safeParse({ ...base, ...bad }).success, false, JSON.stringify(bad));
  }
});

test('unit AC2/AC5: per-entry problems name approval, registration and quantity', () => {
  const approval = { prescriberOnly: true, prescribedBy: vet.name, approvedBy: 'vet' };
  const entry = { name: 'Buprenorphine', prescribedBy: vet.name, quantityDispensed: 10, quantityUnits: 'mL' };
  assert.deepEqual(controlledEntryProblems(entry, { schedule: 'III', vet, date: '2026-12-24', approval }), []);
  const all = controlledEntryProblems({ name: 'Buprenorphine', prescribedBy: 'Dr. X' }, { schedule: 'III', vet: null, date: '2026-12-24', approval: null });
  assert.equal(all.length, 3);
  assert.match(all.join('; '), /needs prescriber-only approval/);
  assert.match(all.join('; '), /no DEA registration/);
  assert.match(all.join('; '), /quantity dispensed and units/);
  assert.match(controlledEntryProblems({ ...entry, quantityUnits: undefined }, { schedule: 'III', vet, date: '2026-12-24', approval }).join(), /quantity dispensed and units/);
  assert.match(controlledEntryProblems(entry, { schedule: 'III', vet, date: '2026-12-24', approval: { ...approval, prescribedBy: 'Dr. Other' } }).join(), /needs prescriber-only approval/);
  // The pre-approval check skips only the approval requirement.
  assert.deepEqual(controlledEntryProblems(entry, { schedule: 'III', vet, date: '2026-12-24', approval: null, requireApproval: false }), []);
});

test('unit AC3: hash chain covers prev_hash and every column, and detects edits', () => {
  const row = (n) => ({ entry_id: `e${n}`, visit_id: 'v', patient_id: 'p', drug_name: 'Buprenorphine', fda_reference: null, schedule: 'III',
    quantity: 10, units: 'mL', prescribed_by: vet.name, dea_registration: 'AN1234563', prescribed_at: '2026-12-24T00:00:00.000Z', approved_by: 'vet', event_id: `ev${n}` });
  const rows = [];
  let prev = GENESIS_HASH;
  for (let n = 1; n <= 3; n++) {
    const r = { ...row(n), prev_hash: prev };
    r.hash = controlledLogHash(prev, r);
    rows.push({ seq: n, ...r });
    prev = r.hash;
  }
  assert.match(rows[0].hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(verifyControlledLogChain(rows), { ok: true, count: 3 });
  assert.equal(verifyControlledLogChain([rows[0], { ...rows[1], quantity: 100 }, rows[2]]).brokenAt, 2);
  assert.equal(verifyControlledLogChain([rows[0], rows[2]]).ok, false);
});

test('unit AC4: export query validation', () => {
  assert.deepEqual(parseControlledExportQuery({ from: '2026-01-01', to: '2026-12-31' }), { from: '2026-01-01', to: '2026-12-31', drug: undefined });
  assert.equal(parseControlledExportQuery({ from: '2024-01-01', to: '2024-12-31', drug: ' Ketamine ' }).drug, 'Ketamine');
  for (const bad of [
    {}, { from: '2026-01-01' }, { from: '2026-02-30', to: '2026-03-01' }, { from: '2026-03-01', to: '2026-02-01' },
    { from: '2025-01-01', to: '2026-01-02' }, { from: '2026-01-01', to: '2026-01-02', drug: '' },
    { from: '2026-01-01', to: '2026-01-02', drug: 'x'.repeat(201) }, { from: '2026-01-01', to: '2026-01-02', extra: '1' },
    { from: ['2026-01-01'], to: '2026-01-02' },
  ]) assert.throws(() => parseControlledExportQuery(bad), { status: 400 }, JSON.stringify(bad));
});

test('unit AC4: CSV quotes every cell and neutralises formulas', () => {
  const csv = controlledLogCsv([{ seq: 1, entry_id: 'e', visit_id: 'v', patient_id: 'p', drug_name: '=HYPERLINK("x")', fda_reference: null,
    schedule: 'II', quantity: 5, units: 'tablets', prescribed_by: '+Dr, "Q"', dea_registration: 'AN1234563', prescribed_at: 't',
    approved_by: '@vet', event_id: 'ev', prev_hash: GENESIS_HASH, hash: 'h' }]);
  const [header, line] = csv.trimEnd().split('\r\n');
  assert.match(header, /^"seq","prescribed_at","drug_name","schedule","quantity","units"/);
  assert.match(line, /"'=HYPERLINK\(""x""\)"/);
  assert.match(line, /"'\+Dr, ""Q"""/);
  assert.match(line, /"'@vet"/);
});
