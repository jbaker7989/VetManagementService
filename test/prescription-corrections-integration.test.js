// #196 CLN-01 integration tests: real stores. Every case runs on node:sqlite, and the backend-neutral cases also run on a
// throwaway PostgreSQL database when VET_PG_TEST_URL is set. Prescriptions are saved through the store's normal
// approval-apply path (trusted reviewer and controlledApproval context), then voided or amended with correctPrescription.
// Synthetic records only; no dose here is a recommendation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../lib/store.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { createDatabaseRoster, createRosterSlot } from '../lib/rosterStore.js';
import { prescriptionStates } from '../lib/prescriptionCorrections.js';
import { TEST_CLINIC_LOCATION } from './helpers/app.js';

const PG = Boolean(process.env.VET_PG_TEST_URL);
const CLINIC = 'north';
const VET = { type: 'staff', id: 'vet', clinicId: CLINIC, role: 'veterinarian' };
const VET2 = { type: 'staff', id: 'vet2', clinicId: CLINIC, role: 'veterinarian' };
const DESK = { type: 'staff', id: 'desk', clinicId: CLINIC, role: 'staff' };
const ADMIN = { type: 'staff', id: 'admin-1', clinicId: CLINIC, role: 'admin' };
const EXECUTOR = { type: 'system', id: 'agent-executor', clinicId: CLINIC, role: 'service' };
const members = [{ sub: 'vet', id: 'vet', role: 'veterinarian' }, { sub: 'vet2', id: 'vet2', role: 'veterinarian' },
  { sub: 'desk', id: 'desk', role: 'staff' }, { sub: 'admin-1', id: 'admin-1', role: 'admin' }, { sub: 'vet9', id: 'vet9', role: 'veterinarian' }];
const env = { VET_CLINIC_ID: CLINIC, VET_STAFF_MEMBERS: JSON.stringify(members) };
const nair = { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' };
const rivera = { id: 'v2', name: 'Dr. Mateo Rivera', staffId: 'vet2', deaRegistration: 'BR1234563', deaExpiresAt: '2099-12-31' };
const carprofen = { name: 'Carprofen', dosage: '1 tablet', frequency: 'q24h', route: 'oral', instructions: 'Synthetic fixture' };
const bup = { name: 'buprenorphine', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'Synthetic fixture',
  quantityDispensed: 3, quantityUnits: 'mL' };
let keySeq = 0;
const key = () => `00000000-0000-4000-8000-${String(++keySeq).padStart(12, '0')}`;

async function openStore(t, backend, { roster = [nair, rivera], hooks, databaseRoster = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vet-196-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rosterPath = path.join(dir, 'vets.json');
  await writeFile(rosterPath, JSON.stringify(roster));
  const slot = createRosterSlot(createVeterinarianRoster({ path: rosterPath }));
  let authority;
  if (backend === 'postgres') {
    const { throwawayPostgres } = await import('./helpers/exportFixtures.js');
    const { createPostgresAuthority } = await import('../lib/storage/postgresAuthority.js');
    const pg = await throwawayPostgres(t);
    authority = createPostgresAuthority({ pool: pg.pool(), schema: 'vetscribe' });
  }
  const store = createStore({ patientsPath: path.join(dir, 'patients.json'), visitsPath: path.join(dir, 'visits.json'),
    clinicLocation: TEST_CLINIC_LOCATION, veterinarians: slot, ...(authority ? { authority } : {}), ...(hooks ? { hooks } : {}) });
  // PostgreSQL: the throwaway fixture ends its pools (after hooks run in registration order), so only SQLite closes here.
  if (backend === 'sqlite') t.after(() => store.close?.());
  await store.bindClinic(CLINIC);
  if (databaseRoster) {
    const db = createDatabaseRoster({ authority: store.authority, env });
    for (const vet of roster) {
      const { id: _id, ...fields } = vet;
      await db.create(fields, { actor: ADMIN });
    }
    slot.use(db);
  }
  const patient = await store.upsertPatient({ name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }, { actor: DESK });
  const visit = await store.upsertVisit({ patientId: patient.id, assignedVeterinarian: 'Dr. Priya Nair', status: 'checked-in' }, { actor: DESK });
  // The approval gate's apply context: the executor commits for the reviewing prescriber (#48, #51).
  const prescribe = (medications, { reviewer = VET, prescribedBy = 'Dr. Priya Nair' } = {}) => store.upsertVisit({ id: visit.id, medications },
    { source: 'chat', actor: EXECUTOR, reviewer, controlledApproval: { prescriberOnly: true, prescribedBy, approvedBy: reviewer.id } });
  const current = async () => (await store.listVisits()).find((v) => v.id === visit.id);
  const correct = (input, actor = VET) => store.correctPrescription({ visitId: visit.id, idempotencyKey: key(), ...input }, { source: 'ui', actor }, { env });
  const target = async (index) => { const m = (await current()).medications[index]; return { name: m.name, prescribedAt: m.prescribedAt }; };
  const log = () => store.listControlledSubstanceLog({ from: '2000-01-01', to: '2099-12-31' });
  const events = async (action) => (await store.listAuditEvents()).filter((e) => e.action === action);
  return { store, slot, visit, patient, prescribe, current, correct, target, log, events, rosterPath };
}

const backends = ['sqlite', ...(PG ? ['postgres'] : [])];
const refused = (status, code) => (error) => error.status === status && (!code || error.code === code);

for (const backend of backends) {
  test(`integration (${backend}) AC1/AC2: a void keeps the original, links the correction and commits revision and audit together`, async (t) => {
    const f = await openStore(t, backend);
    await f.prescribe([carprofen]);
    const before = (await f.current()).medications;
    const changesBefore = (await f.store.listChanges()).length;
    const result = await f.correct({ index: 0, kind: 'void', reason: 'Entered on the wrong visit', expected: await f.target(0) });
    assert.equal(result.replayed, false);
    const visit = await f.current();
    assert.deepEqual(visit.medications, before, 'the original entry is never rewritten');
    assert.equal(visit.prescriptionCorrections.length, 1);
    const [c] = visit.prescriptionCorrections;
    assert.deepEqual({ kind: c.kind, index: c.index, name: c.name, replacementIndex: c.replacementIndex, reason: c.reason, prescribedBy: c.prescribedBy, signedOffBy: c.signedOffBy },
      { kind: 'void', index: 0, name: 'Carprofen', replacementIndex: null, reason: 'Entered on the wrong visit', prescribedBy: 'Dr. Priya Nair', signedOffBy: 'vet' });
    assert.deepEqual(prescriptionStates(visit).map((s) => s.state), ['voided']);
    const changes = await f.store.listChanges();
    assert.equal(changes.length, changesBefore + 1);
    assert.deepEqual(changes.at(-1).before.prescriptionCorrections ?? [], []);
    const [event] = await f.events('prescription.voided');
    assert.equal(event.outcome, 'success');
    assert.equal(event.actor.id, 'vet');
    assert.deepEqual(event.target, { type: 'visit', id: f.visit.id });
    assert.doesNotMatch(JSON.stringify(event), /wrong visit/, 'the free-text reason never reaches audit');
  });

  test(`integration (${backend}) AC1/AC2: an amendment appends a validated replacement by the original prescriber and links both ways`, async (t) => {
    const f = await openStore(t, backend);
    await f.prescribe([carprofen]);
    await f.correct({ index: 0, kind: 'amend', reason: 'Wrong dose recorded', expected: await f.target(0), replacement: { ...carprofen, dosage: '2 tablets' } });
    const visit = await f.current();
    assert.equal(visit.medications.length, 2);
    const replacement = visit.medications[1];
    assert.equal(replacement.dosage, '2 tablets');
    assert.equal(replacement.prescribedBy, 'Dr. Priya Nair');
    assert.equal(replacement.prescriberId, visit.medications[0].prescriberId);
    assert.equal(replacement.ownerName, 'Owner One');
    assert.equal(replacement.location, TEST_CLINIC_LOCATION);
    assert.ok(replacement.prescribedAt);
    const states = prescriptionStates(visit);
    assert.deepEqual(states.map((s) => s.state), ['superseded', 'current']);
    assert.equal(states[0].replacedBy, 1);
    assert.equal(states[1].replaces, 0);
    assert.equal((await f.events('prescription.amended')).length, 1);
  });

  test(`integration (${backend}) AC1.c: a retry returns the prior outcome; the same key with different input is a conflict`, async (t) => {
    const f = await openStore(t, backend);
    await f.prescribe([carprofen]);
    const input = { visitId: f.visit.id, index: 0, kind: 'void', reason: 'Duplicate entry', expected: await f.target(0), idempotencyKey: key() };
    const first = await f.store.correctPrescription(input, { source: 'ui', actor: VET }, { env });
    const again = await f.store.correctPrescription(input, { source: 'ui', actor: VET }, { env });
    assert.equal(again.replayed, true);
    assert.deepEqual(again.record, first.record);
    assert.equal((await f.current()).prescriptionCorrections.length, 1);
    assert.equal((await f.events('prescription.voided')).length, 1);
    await assert.rejects(f.store.correctPrescription({ ...input, reason: 'Another reason' }, { source: 'ui', actor: VET }, { env }), refused(409));
  });

  test(`integration (${backend}) AC2.b: parallel amendments leave exactly one current replacement; a stale target is refused`, async (t) => {
    const f = await openStore(t, backend);
    await f.prescribe([carprofen]);
    const expected = await f.target(0);
    await new Promise((resolve) => setTimeout(resolve, 5)); // the replacement's prescribedAt must differ from the original's
    const outcomes = await Promise.allSettled([1, 2, 3].map((n) => f.correct({ index: 0, kind: 'amend', reason: `Dose fix ${n}`, expected,
      replacement: { ...carprofen, dosage: `${n + 1} tablets` } })));
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
    for (const o of outcomes.filter((o) => o.status === 'rejected')) assert.equal(o.reason.status, 409, o.reason.message);
    const visit = await f.current();
    assert.equal(visit.medications.length, 2);
    assert.equal(visit.prescriptionCorrections.length, 1);
    assert.deepEqual(prescriptionStates(visit).map((s) => s.state), ['superseded', 'current']);
    await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'Late void', expected }), refused(409, 'CORRECTION_ALREADY_CORRECTED'));
    await assert.rejects(f.correct({ index: 1, kind: 'void', reason: 'Stale view', expected }), refused(409, 'CORRECTION_STALE'));
  });

  test(`integration (${backend}) AC3: a controlled void appends a linked correction row; earlier rows are unchanged and the chain verifies`, async (t) => {
    const f = await openStore(t, backend);
    await f.prescribe([bup]);
    const [original] = await f.log();
    await f.correct({ index: 0, kind: 'void', reason: 'Recorded against the wrong patient', expected: await f.target(0) });
    const rows = await f.log();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], original, 'the original row is byte-for-byte unchanged');
    const row = rows[1];
    assert.equal(row.entry_id, `void:${original.entry_id}`);
    for (const column of ['visit_id', 'patient_id', 'drug_name', 'schedule', 'quantity', 'units', 'prescribed_by', 'dea_registration']) assert.equal(row[column], original[column], column);
    assert.equal(row.approved_by, 'vet');
    assert.equal(row.prev_hash, original.hash);
    const [event] = await f.events('prescription.voided');
    assert.equal(row.event_id, event.eventId);
    assert.deepEqual(await f.store.verifyControlledSubstanceLog(), { ok: true, count: 2 });
    assert.equal((await f.current()).prescriptionCorrections[0].controlledEntryId, row.entry_id);
  });

  test(`integration (${backend}) AC3.b: a controlled amendment writes the replacement row and the correction row in one event`, async (t) => {
    const f = await openStore(t, backend);
    await f.prescribe([bup]);
    const [original] = await f.log();
    await f.correct({ index: 0, kind: 'amend', reason: 'Quantity entered wrongly', expected: await f.target(0), replacement: { ...bup, quantityDispensed: 2 } });
    const rows = await f.log();
    assert.equal(rows.length, 3);
    const [, replacementRow, correctionRow] = rows;
    assert.equal(replacementRow.quantity, 2);
    assert.equal(replacementRow.approved_by, 'vet');
    assert.equal(correctionRow.entry_id, `amend:${original.entry_id}`);
    assert.equal(correctionRow.event_id, replacementRow.event_id);
    assert.deepEqual(await f.store.verifyControlledSubstanceLog(), { ok: true, count: 3 });
    // The report status of the original comes from a bounded lookup of its own correction ids.
    const status = await f.store.controlledSubstanceStatus([original]);
    assert.equal(status.get(original.entry_id), 'superseded');
    assert.equal((await f.store.controlledSubstanceStatus([replacementRow])).get(replacementRow.entry_id), undefined);
  });
}

test('integration (sqlite) AC1.a: a different vet, desk staff and a deactivated prescriber are refused; nothing changes', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen]);
  const expected = await f.target(0);
  const snapshot = JSON.stringify(await f.current());
  await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'Not mine', expected }, VET2), refused(403, 'CORRECTION_FORBIDDEN'));
  await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'Front desk', expected }, DESK), refused(403, 'CORRECTION_FORBIDDEN'));
  await writeFile(f.rosterPath, JSON.stringify([rivera])); // Dr. Nair left the active roster
  await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'After leaving', expected }), refused(403, 'CORRECTION_FORBIDDEN'));
  assert.equal(JSON.stringify(await f.current()), snapshot);
  assert.equal((await f.events('prescription.voided')).length, 0);
});

test('integration (sqlite, review) AC1.a: a namesake vet with a new roster id cannot sign the original prescriber\'s record', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen]);
  const expected = await f.target(0);
  await writeFile(f.rosterPath, JSON.stringify([{ id: 'v9', name: 'Dr. Priya Nair', staffId: 'vet9' }, rivera]));
  await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'Namesake', expected }, { ...VET, id: 'vet9' }), refused(403, 'CORRECTION_FORBIDDEN'));
  // a rename of the original keeps the identity, so the original prescriber can still sign
  await writeFile(f.rosterPath, JSON.stringify([{ ...nair, name: 'Dr. Priya Nair-Okafor' }, rivera]));
  await f.correct({ index: 0, kind: 'void', reason: 'Renamed prescriber', expected });
  assert.equal((await f.current()).prescriptionCorrections[0].prescribedBy, 'Dr. Priya Nair-Okafor');
});

test('integration (sqlite) AC1.a: the database roster is re-read inside the commit transaction', async (t) => {
  const f = await openStore(t, 'sqlite', { databaseRoster: true });
  await f.prescribe([carprofen]);
  const expected = await f.target(0);
  const db = f.slot.current;
  const [row] = (await db.listAll()).filter((vet) => vet.name === 'Dr. Priya Nair');
  // The pre-check view (list) still says active; the transaction view (listIn) is authoritative.
  const staleList = await db.list();
  f.slot.use({ ...db, list: async () => staleList, listIn: db.listIn });
  await db.update(row.id, { active: false }, { actor: ADMIN, expectedRevision: row.revision });
  await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'Deactivated before commit', expected }), refused(403, 'CORRECTION_FORBIDDEN'));
  assert.equal((await f.current()).prescriptionCorrections, undefined);
});

test('integration (sqlite, review) AC1.a: older entries sign off only from attributable save evidence', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen]); // saved through approval: the change revision names the reviewing staff member
  const saved = (await f.current()).medications[0];
  const { prescriberId: _id, prescriberStaffId: _staff, ...older } = saved; // the shape saved before #196 (display name only)
  // A restore puts the older shape back plus an entry with no attributable save (e.g. a legacy import).
  const patients = await f.store.listPatients();
  const visits = (await f.store.listVisits()).map((v) => (v.id === f.visit.id ? { ...v, medications: [older, { ...older, name: 'Maropitant' }] } : v));
  await f.store.restoreState({ snapshotId: 'seed-legacy', patients, visits }, { actor: ADMIN, forcePrescription: { reason: 'Synthetic legacy fixture for #196' } });
  await assert.rejects(f.correct({ index: 1, kind: 'void', reason: 'Unattributable', expected: await f.target(1) }), refused(409, 'CORRECTION_IDENTITY_UNVERIFIED'));
  await assert.rejects(f.correct({ index: 0, kind: 'void', reason: 'Not the reviewer', expected: await f.target(0) }, VET2), refused(403, 'CORRECTION_FORBIDDEN'));
  await f.correct({ index: 0, kind: 'void', reason: 'Attributable older entry', expected: await f.target(0) });
  assert.equal((await f.current()).prescriptionCorrections[0].signedOffBy, 'vet');
});

test('integration (sqlite) AC1.b: an invalid replacement is refused by the prescription path and nothing is saved', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen]);
  const snapshot = JSON.stringify(await f.current());
  await assert.rejects(f.correct({ index: 0, kind: 'amend', reason: 'Switch to controlled', expected: await f.target(0),
    replacement: { ...bup, quantityDispensed: undefined, quantityUnits: undefined } }), (error) => error.code === 'PRESCRIPTION_RECORD_INCOMPLETE');
  await f.store.upsertPatient({ id: f.patient.id, isActive: false, deathDate: '2026-12-01' }, { actor: VET });
  await assert.rejects(f.correct({ index: 0, kind: 'amend', reason: 'After death', expected: await f.target(0), replacement: carprofen }),
    (error) => error.status >= 400 && error.status < 500);
  assert.equal(JSON.stringify((await f.current()).medications), JSON.stringify(JSON.parse(snapshot).medications));
  assert.equal((await f.current()).prescriptionCorrections, undefined);
});

test('integration (sqlite) AC2.c/AC3.b: a failed correction row rolls back the replacement, transition, audit and request', async (t) => {
  let fail = true;
  const f = await openStore(t, 'sqlite', { hooks: { beforeControlledSubstanceLog: (row) => { if (fail && row.entry_id.startsWith('amend:')) throw new Error('log offline'); } } });
  await f.prescribe([bup]);
  const before = { visit: JSON.stringify(await f.current()), log: JSON.stringify(await f.log()) };
  const input = { visitId: f.visit.id, index: 0, kind: 'amend', reason: 'Quantity fix', expected: await f.target(0), replacement: { ...bup, quantityDispensed: 2 }, idempotencyKey: key() };
  await assert.rejects(f.store.correctPrescription(input, { source: 'ui', actor: VET }, { env }), /log offline/);
  assert.equal(JSON.stringify(await f.current()), before.visit);
  assert.equal(JSON.stringify(await f.log()), before.log);
  assert.equal((await f.events('prescription.amended')).length, 0);
  fail = false;
  const retried = await f.store.correctPrescription(input, { source: 'ui', actor: VET }, { env });
  assert.equal(retried.replayed, false, 'the failed attempt left no request row behind');
  assert.equal((await f.log()).length, 3);
});

test('integration (sqlite) AC2.a: retention (#53) refuses a revert that would undo a void or drop a replacement', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen, { ...carprofen, name: 'Maropitant' }]);
  await f.correct({ index: 0, kind: 'void', reason: 'Wrong visit', expected: await f.target(0) });
  const voidChange = (await f.store.listChanges()).at(-1);
  await assert.rejects(f.store.revertChange(voidChange.id), (error) => error.code === 'PRESCRIPTION_RETENTION');
  await f.correct({ index: 1, kind: 'amend', reason: 'Dose fix', expected: await f.target(1), replacement: { ...carprofen, name: 'Maropitant', dosage: '2 tablets' } });
  const amendChange = (await f.store.listChanges()).at(-1);
  await assert.rejects(f.store.revertChange(amendChange.id));
  assert.equal((await f.current()).prescriptionCorrections.length, 2);
});

test('integration (sqlite) AC2.c/AC4.c: other write paths cannot forge corrections, and pre-#196 visits read unchanged', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen]);
  const forged = { id: 'rxc-x', kind: 'void', index: 0, name: 'Carprofen', prescribedAt: (await f.current()).medications[0].prescribedAt, reason: 'forged' };
  await f.store.upsertVisit({ id: f.visit.id, prescriptionCorrections: [forged], diagnosis: 'Synthetic' }, { actor: DESK });
  const visit = await f.current();
  assert.equal(visit.prescriptionCorrections, undefined);
  assert.equal(visit.diagnosis, 'Synthetic');
  assert.deepEqual(prescriptionStates(visit).map((s) => s.state), ['current']);
});

test('integration (sqlite, review) AC2.a/AC3: forced recovery can never undo a controlled correction the log already records', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([bup]);
  const preCorrection = { patients: await f.store.listPatients(), visits: await f.store.listVisits() };
  await f.correct({ index: 0, kind: 'void', reason: 'Wrong patient', expected: await f.target(0) });
  const voidChange = (await f.store.listChanges()).at(-1);
  const after = { visit: JSON.stringify(await f.current()), log: JSON.stringify(await f.log()) };
  const force = { reason: 'Synthetic forced recovery for #196' };
  await assert.rejects(f.store.restoreState({ snapshotId: 'pre-correction', ...preCorrection }, { actor: ADMIN, forcePrescription: force }),
    (error) => error.code === 'PRESCRIPTION_CORRECTION_LOCKED' && /cannot override/.test(error.message));
  await assert.rejects(f.store.revertChange(voidChange.id, { force: true, forcePrescription: force, removePrescriptions: force }),
    (error) => error.code === 'PRESCRIPTION_CORRECTION_LOCKED');
  assert.equal(JSON.stringify(await f.current()), after.visit, 'the visit still shows the entry voided');
  assert.equal(JSON.stringify(await f.log()), after.log);
  const [original] = await f.log();
  assert.equal((await f.store.controlledSubstanceStatus([original])).get(original.entry_id), 'voided', 'the report agrees with the visit');
  assert.equal((await f.events('prescription.force_removed')).length, 0);
});

test('integration (sqlite, review) AC2.a: an ordinary correction follows the #53 forced path: refused, or forced, audited and kept in history', async (t) => {
  const f = await openStore(t, 'sqlite');
  await f.prescribe([carprofen]);
  await f.correct({ index: 0, kind: 'void', reason: 'Wrong visit', expected: await f.target(0) });
  const voidChange = (await f.store.listChanges()).at(-1);
  await assert.rejects(f.store.revertChange(voidChange.id), (error) => error.code === 'PRESCRIPTION_RETENTION');
  await f.store.revertChange(voidChange.id, { forcePrescription: { reason: 'Synthetic operator recovery for #196' } });
  const visit = await f.current();
  assert.deepEqual(prescriptionStates(visit).map((s) => s.state), ['current'], 'documented: a forced revert makes the ordinary entry current again');
  const [forced] = await f.events('prescription.force_removed');
  assert.equal(forced.metadata.count, 1);
  assert.doesNotMatch(JSON.stringify(forced), /Wrong visit/, 'the reason stays out of audit');
  assert.ok(forced.protectedRevisionRef, 'the removed correction is kept in protected revision history');
});
