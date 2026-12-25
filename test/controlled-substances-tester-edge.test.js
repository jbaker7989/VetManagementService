// #51 MA-09 tester edge cases (round 5, independent review). Real node:sqlite store and the real approval gate.
// Tests marked "(bug)" fail against the current implementation and describe the expected behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { createTempStore } from './helpers/app.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { AUTHORITY_FILE } from '../lib/store.js';
import { defaultScheduleOf, needsPrescriberSignOff } from '../lib/prescriberGate.js';
import { visitFields } from '../lib/schema.js';

const VET = { type: 'staff', id: 'vet', clinicId: 'north', role: 'veterinarian' };
const env = { VET_CLINIC_ID: 'north', VET_STAFF_MEMBERS: JSON.stringify([{ sub: 'vet', id: 'vet', role: 'veterinarian' }]) };
const nair = { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' };
const bup = { name: 'Buprenorphine 0.3 mg/mL', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'Give in cheek pouch',
  quantityDispensed: 5, quantityUnits: 'mL' };
const carprofen = { name: 'Carprofen', dosage: '4 mg/kg', frequency: 'daily', route: 'oral', instructions: 'With food' };
const approval = (prescribedBy = 'Dr. Priya Nair') => ({ prescriberOnly: true, prescribedBy, approvedBy: 'vet' });
const utcDay = (offsetDays) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

async function fixture(t, { roster = [nair], visits } = {}) {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'cs-edge-'));
  t.after(() => rm(rosterDir, { recursive: true, force: true }));
  const rosterPath = path.join(rosterDir, 'vets.json');
  await writeFile(rosterPath, JSON.stringify(roster));
  const vets = createVeterinarianRoster({ path: rosterPath });
  const f = await createTempStore({
    patients: [{ id: 'p1', name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }],
    visits: visits ?? [{ id: 'visit', patientId: 'p1', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
    storeOptions: { veterinarians: vets },
  });
  await f.store.bindClinic('north');
  const gate = createApprovalGate({ store: f.store, timeoutMs: 60000 });
  gate.configurePrescribers({ env, roster: vets });
  t.after(async () => { await gate.cancelAll(); await f.close(); });
  const propose = async (session, fields) => {
    const done = gate.propose(session, 'upsert_visit', { id: 'visit', ...fields }, 'chat');
    while (!(await gate.list(session)).length) await new Promise(setImmediate);
    const id = (await gate.list(session))[0].id;
    await gate.whenRecorded(id);
    return { id, done };
  };
  const logRows = () => {
    const db = new DatabaseSync(path.join(f.directory, 'memory', AUTHORITY_FILE));
    try { return db.prepare('SELECT * FROM controlled_substance_log ORDER BY seq').all(); } finally { db.close(); }
  };
  const meds = async () => (await f.store.listVisits()).find((v) => v.id === 'visit').medications;
  return { ...f, gate, propose, logRows, meds };
}

// --- Unit ---

test('unit AC5 (fixed d4a3cca): common scheduled drugs entered manually by name still need prescriber sign-off', () => {
  // Morphine, methadone, oxycodone and hydrocodone are C-II; alfaxalone and alprazolam are C-IV. None is in KNOWN_CONTROLLED,
  // so a manual entry with no fdaReference is treated as unscheduled: no prescriber sign-off, no DEA check, no log row.
  for (const name of ['Morphine sulfate 10 mg/mL', 'Methadone', 'Oxycodone', 'Hydrocodone', 'Alfaxalone', 'Alprazolam']) {
    assert.ok(defaultScheduleOf({ name }), `${name} should resolve to a DEA schedule`);
    assert.equal(needsPrescriberSignOff({ name }, { scheduleOf: defaultScheduleOf }), true, name);
  }
});

test('unit AC5 (fixed d4a3cca): an invisible character inside a known controlled name does not hide its schedule', () => {
  // U+200B zero-width space and U+00AD soft hyphen render as "Buprenorphine" but are not stripped by the store.
  for (const name of ['Bupre​norphine', 'Bupre­norphine', 'Fenta‍nyl']) {
    assert.ok(defaultScheduleOf({ name }), JSON.stringify(name));
  }
});

test('unit K1 (fixed d4a3cca): quantityUnits is required with quantityDispensed, and the other way round', () => {
  const schema = z.object(visitFields);
  assert.equal(schema.safeParse({ medications: [{ ...carprofen, quantityDispensed: 10, quantityUnits: 'tablets' }] }).success, true);
  assert.equal(schema.safeParse({ medications: [{ ...carprofen, quantityDispensed: 10 }] }).success, false, 'quantity without units');
  assert.equal(schema.safeParse({ medications: [{ ...carprofen, quantityUnits: 'tablets' }] }).success, false, 'units without quantity');
});

test('unit K1: quantity bounds and units enum are enforced by the shared schema', () => {
  const schema = z.object(visitFields);
  for (const quantityDispensed of [0, -1, 10000.5, Number.POSITIVE_INFINITY, Number.NaN, '10']) {
    assert.equal(schema.safeParse({ medications: [{ ...bup, quantityDispensed }] }).success, false, String(quantityDispensed));
  }
  assert.equal(schema.safeParse({ medications: [{ ...bup, quantityDispensed: 10000 }] }).success, true, 'upper bound is inclusive');
  for (const quantityUnits of ['ml', 'Tablets', 'drops', '']) {
    assert.equal(schema.safeParse({ medications: [{ ...bup, quantityUnits }] }).success, false, quantityUnits);
  }
});

// --- Integration ---

test('integration AC1: a registration that expires today (UTC) still allows prescribing; one that expired yesterday does not', async (t) => {
  const today = await fixture(t, { roster: [{ ...nair, deaExpiresAt: utcDay(0) }] });
  assert.equal(await today.store.prescriptionProblem({ id: 'visit', medications: [bup] }), null);
  const ok = await today.propose('s1', { medications: [bup] });
  assert.equal(await today.gate.approve('s1', ok.id, VET), true);
  assert.equal(today.logRows().length, 1);

  const yesterday = await fixture(t, { roster: [{ ...nair, deaExpiresAt: utcDay(-1) }] });
  const refused = await yesterday.propose('s1', { medications: [bup] });
  await assert.rejects(yesterday.gate.approve('s1', refused.id, VET), new RegExp(`expired on ${utcDay(-1)}`));
  assert.deepEqual(await yesterday.meds(), []);
  assert.equal(yesterday.logRows().length, 0);
});

test('integration AC3: two scheduled entries in one approved change write two chained rows with the same event', async (t) => {
  const f = await fixture(t);
  const { id, done } = await f.propose('s1', { medications: [bup, { ...bup, name: 'Diazepam 5 mg', quantityDispensed: 10, quantityUnits: 'tablets' }, carprofen] });
  assert.equal(await f.gate.approve('s1', id, VET), true);
  assert.equal((await done).approved, true);
  const rows = f.logRows();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.schedule), ['III', 'IV']);
  assert.equal(rows[0].event_id, rows[1].event_id);
  assert.equal(rows[1].prev_hash, rows[0].hash);
  assert.notEqual(rows[0].entry_id, rows[1].entry_id);
  assert.deepEqual(await f.store.verifyControlledSubstanceLog(), { ok: true, count: 2 });
});

test('integration AC5: trusted approval for a different prescriber, or a malformed approval, saves nothing', async (t) => {
  const rivera = { id: 'v2', name: 'Dr. Mateo Rivera', deaRegistration: 'AR7654329', deaExpiresAt: '2099-12-31' };
  const f = await fixture(t, { roster: [nair, rivera] });
  const ctx = (controlledApproval, n) => ({ source: 'ui', reviewer: VET, requestId: `edge-${n}`, controlledApproval });
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [bup] }, ctx(approval('Dr. Mateo Rivera'), 1)), /needs prescriber-only approval/);
  for (const [n, bad] of [
    [2, { ...approval(), prescriberOnly: 'true' }],
    [3, { ...approval(), approvedBy: '' }],
    [4, { ...approval(), prescribedBy: '   ' }],
    [5, 'yes'],
  ]) {
    await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [bup] }, ctx(bad, n)), /needs prescriber-only approval/, JSON.stringify(bad));
  }
  assert.deepEqual(await f.meds(), []);
  assert.equal(f.logRows().length, 0);
});

test('integration AC3: a repeated request with the same requestId writes the log row only once', async (t) => {
  const f = await fixture(t);
  const ctx = { source: 'ui', reviewer: VET, requestId: 'edge-replay', controlledApproval: approval() };
  const first = await f.store.mutateVisit({ id: 'visit', medications: [bup] }, ctx);
  const second = await f.store.mutateVisit({ id: 'visit', medications: [bup] }, ctx);
  assert.equal(second.replayed, true);
  assert.equal(first.event.eventId, second.event.eventId);
  assert.equal((await f.meds()).length, 1);
  assert.equal(f.logRows().length, 1);
});

test('integration AC3: concurrent approvals keep one unbroken chain', async (t) => {
  const f = await fixture(t);
  const a = await f.propose('s1', { medications: [bup] });
  const b = await f.propose('s2', { medications: [{ ...bup, name: 'Ketamine', quantityDispensed: 2 }] });
  const c = await f.propose('s3', { medications: [{ ...bup, name: 'Butorphanol', quantityDispensed: 3 }] });
  const results = await Promise.all([f.gate.approve('s1', a.id, VET), f.gate.approve('s2', b.id, VET), f.gate.approve('s3', c.id, VET)]);
  assert.deepEqual(results, [true, true, true]);
  const rows = f.logRows();
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map((r) => r.prev_hash)).size, 3);
  assert.deepEqual(await f.store.verifyControlledSubstanceLog(), { ok: true, count: 3 });
});

test('integration backward compatibility: a visit holding an older scheduled entry can still take an unscheduled one', async (t) => {
  // Before #51 the hard block only checked fdaReference, so a manual "Buprenorphine" entry could already be saved.
  const legacy = { ...bup, quantityDispensed: undefined, quantityUnits: undefined, prescribedBy: 'Dr. Priya Nair', ownerName: 'Owner One',
    prescribedAt: '2026-01-02T03:04:05.000Z', location: 'Test clinic' };
  delete legacy.quantityDispensed; delete legacy.quantityUnits;
  const f = await fixture(t, { visits: [{ id: 'visit', patientId: 'p1', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [legacy] }] });
  await f.store.upsertVisit({ id: 'visit', medications: [carprofen] }, { source: 'ui', reviewer: VET, requestId: 'edge-legacy' });
  const meds = await f.meds();
  assert.equal(meds.length, 2);
  assert.equal(meds[0].deaSchedule, undefined, 'existing entries are never rewritten');
  assert.equal(f.logRows().length, 0);
});

test('integration AC5 (fixed d4a3cca): a direct write of a controlled name hidden by a zero-width space is refused', async (t) => {
  const f = await fixture(t);
  await f.store.upsertVisit({ id: 'visit', medications: [{ ...bup, name: 'Bupre​norphine 0.3 mg/mL' }] }, { source: 'ui', reviewer: VET, requestId: 'edge-zw' })
    .then(() => assert.fail('saved a scheduled drug with no prescriber approval, DEA check or log row'), (error) => assert.match(error.message, /needs prescriber-only approval/));
});

test('integration AC4: export date filter is inclusive of the prescribing day in UTC', async (t) => {
  const f = await fixture(t);
  await f.store.mutateVisit({ id: 'visit', medications: [bup] }, { source: 'ui', reviewer: VET, requestId: 'edge-day', controlledApproval: approval() });
  const day = f.logRows()[0].prescribed_at.slice(0, 10);
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const prev = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  assert.equal((await f.store.listControlledSubstanceLog({ from: day, to: day })).length, 1);
  assert.equal((await f.store.listControlledSubstanceLog({ from: next, to: next })).length, 0);
  assert.equal((await f.store.listControlledSubstanceLog({ from: prev, to: prev })).length, 0);
  assert.equal((await f.store.listControlledSubstanceLog({ from: day, to: day, drug: 'BUPRENORPHINE' })).length, 1);
  assert.equal((await f.store.listControlledSubstanceLog({ from: day, to: day, drug: 'ketamine' })).length, 0);
});

// --- Re-test after d4a3cca (round 5) ---

test('unit AC5 (fixed d63e89a): look-alike letters and combining marks do not hide a controlled name', () => {
  // NFKC does not fold Cyrillic look-alikes (U+043E о, U+0430 а, U+041C М) or strip combining accents, so each of these
  // renders as a controlled name but resolves to no schedule.
  for (const name of ['Mоrphine', 'Мorphine', 'Ketаmine', 'Fentаnyl', 'Mórphine', 'Morphiné', 'Morphıne']) {
    assert.ok(defaultScheduleOf({ name }), JSON.stringify(name));
  }
});

test('integration AC5 (fixed d63e89a): a direct write of a controlled name spelled with a Cyrillic letter is refused', async (t) => {
  const f = await fixture(t);
  await f.store.upsertVisit({ id: 'visit', medications: [{ ...bup, name: 'Mоrphine 10 mg/mL' }] }, { source: 'ui', reviewer: VET, requestId: 'edge-cyrillic' })
    .then(() => assert.fail('saved a scheduled drug with no prescriber approval, DEA check or log row'), (error) => assert.match(error.message, /needs prescriber-only approval/));
});

test('unit AC5 (fixed d63e89a): a controlled name written straight against its strength is still scheduled', () => {
  for (const name of ['Ketamine100mg/mL', 'Buprenorphine0.3mg/mL', 'Methadone10mg']) assert.ok(defaultScheduleOf({ name }), name);
});

test('unit AC5 (fixed d63e89a): codeine fails closed to its most restrictive schedule instead of being unscheduled', () => {
  // 21 CFR 1308.12(b)(1)(i) lists codeine itself in C-II; only limited preparations are C-III or C-V.
  assert.equal(defaultScheduleOf({ name: 'Codeine phosphate 15 mg' }), 'II');
});

test('unit AC5 (fixed d63e89a): common veterinary brands of listed generics are scheduled', () => {
  // Zorbium (buprenorphine transdermal, cats), Tussigon (hydrocodone and homatropine, dogs), Somnasol (pentobarbital and phenytoin).
  assert.equal(defaultScheduleOf({ name: 'Zorbium' }), 'III');
  assert.equal(defaultScheduleOf({ name: 'Tussigon' }), 'II');
  assert.equal(defaultScheduleOf({ name: 'Somnasol' }), 'III');
});

test('integration AC5: names hidden by format characters or fullwidth letters now need the prescriber and are saved normalised', async (t) => {
  const f = await fixture(t);
  for (const [n, name] of [[1, 'Bupre​nor­phine'], [2, 'Ｋｅｔａｍｉｎｅ']]) {
    await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...bup, name }] }, { source: 'ui', reviewer: VET, requestId: `edge-nfkc-${n}` }), /needs prescriber-only approval/);
  }
  const { id } = await f.propose('s1', { medications: [{ ...bup, name: 'Bupre​norphine  0.3\tmg/mL' }] });
  assert.equal((await f.gate.prescriberStatus(id, VET)).prescriberOnly, true);
  assert.equal(await f.gate.approve('s1', id, VET), true);
  assert.equal((await f.meds())[0].name, 'Buprenorphine 0.3 mg/mL');
  assert.equal(f.logRows()[0].drug_name, 'Buprenorphine 0.3 mg/mL');
});

// --- Re-test 2 after d63e89a (round 5) ---

test('unit: the Latin-script rule accepts ordinary names with diacritics, symbols and punctuation', () => {
  const schema = z.object(visitFields);
  for (const name of ['Vetmedin®', 'Amoxicillin/Clavulanate', 'Rimadyl (carprofen)', 'Clavamox™', 'Metacam® 1.5 mg/mL', 'Kéflex',
    'Sulfadiméthoxine', 'Œstradiol', 'Lactated Ringer’s', 'Enrofloxacin “Baytril”', 'Omeprazole – 20 mg', 'Prednisolone ½ tab', 'Vitamin B₁₂']) {
    assert.equal(schema.safeParse({ medications: [{ ...carprofen, name }] }).success, true, name);
    assert.equal(defaultScheduleOf({ name }), null, name);
  }
});

test('unit (bug): a dose written with the micro sign (µg) is not refused as a non-Latin name', () => {
  // U+00B5 MICRO SIGN becomes Greek mu (U+03BC) under NFKC, so "µg" now counts as a non-Latin letter.
  const schema = z.object(visitFields);
  assert.equal(schema.safeParse({ medications: [{ ...carprofen, name: 'Dexmedetomidine 0.5 µg/kg' }] }).success, true);
  assert.equal(defaultScheduleOf({ name: 'Dexmedetomidine 0.5 µg/kg' }), null, 'dexmedetomidine is not controlled');
});

test('integration (bug): an unscheduled entry whose name has a microgram strength (µg) can be saved', async (t) => {
  const f = await fixture(t);
  await f.store.upsertVisit({ id: 'visit', medications: [{ ...carprofen, name: 'Dexmedetomidine 0.5 µg/kg' }] }, { source: 'ui', reviewer: VET, requestId: 'edge-micro' });
  assert.equal((await f.meds()).length, 1);
});
