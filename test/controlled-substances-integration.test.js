// #51 MA-09 integration tests: real node:sqlite store and the real approval gate (clinic-scoped prescriber
// sign-off). Covers the store refusals, the same-transaction log write, an injected log failure and the triggers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTempStore } from './helpers/app.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { AUTHORITY_FILE } from '../lib/store.js';
import { GENESIS_HASH, controlledLogHash } from '../lib/controlledSubstances.js';

const VET = { type: 'staff', id: 'vet', clinicId: 'north', role: 'veterinarian' };
const env = { VET_CLINIC_ID: 'north', VET_STAFF_MEMBERS: JSON.stringify([{ sub: 'vet', id: 'vet', role: 'veterinarian' }]) };
const nair = { id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' };
const bup = { name: 'Buprenorphine 0.3 mg/mL', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'Give in cheek pouch',
  quantityDispensed: 5, quantityUnits: 'mL' };

async function fixture(t, { roster = [nair], hooks } = {}) {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'cs-roster-'));
  t.after(() => rm(rosterDir, { recursive: true, force: true }));
  const rosterPath = path.join(rosterDir, 'vets.json');
  await writeFile(rosterPath, JSON.stringify(roster));
  const vets = createVeterinarianRoster({ path: rosterPath });
  const f = await createTempStore({
    patients: [{ id: 'p1', name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }],
    visits: [{ id: 'visit', patientId: 'p1', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
    storeOptions: { veterinarians: vets, ...(hooks ? { hooks } : {}) },
  });
  await f.store.bindClinic('north');
  const gate = createApprovalGate({ store: f.store, timeoutMs: 60000 });
  gate.configurePrescribers({ env, roster: vets });
  t.after(async () => { await gate.cancelAll(); await f.close(); });
  const propose = async (fields) => {
    const done = gate.propose('s1', 'upsert_visit', { id: 'visit', ...fields }, 'chat');
    while (!(await gate.list('s1')).length) await new Promise(setImmediate);
    const id = (await gate.list('s1'))[0].id;
    await gate.whenRecorded(id);
    return { id, done };
  };
  const logRows = () => {
    const db = new DatabaseSync(path.join(f.directory, 'memory', AUTHORITY_FILE));
    try { return db.prepare('SELECT * FROM controlled_substance_log ORDER BY seq').all(); } finally { db.close(); }
  };
  const meds = async () => (await f.store.listVisits())[0].medications;
  return { ...f, gate, propose, logRows, meds };
}

for (const [label, roster, pattern] of [
  ['missing registration', [{ ...nair, deaRegistration: undefined, deaExpiresAt: undefined }], /Dr\. Priya Nair has no DEA registration on the clinic roster/],
  ['expired registration', [{ ...nair, deaExpiresAt: '2020-01-01' }], /DEA registration expired on 2020-01-01/],
]) {
  test(`integration AC1: ${label} refuses the scheduled entry before and at approval, nothing saved`, async (t) => {
    const f = await fixture(t, { roster });
    assert.match(await f.store.prescriptionProblem({ id: 'visit', medications: [bup] }), pattern);
    const { id, done } = await f.propose({ medications: [bup] });
    await assert.rejects(f.gate.approve('s1', id, VET), (error) => error.code === 'PRESCRIPTION_RECORD_INCOMPLETE' && pattern.test(error.message) && /Nothing was saved/.test(error.message));
    assert.equal((await done).approved, false);
    assert.deepEqual(await f.meds(), []);
    assert.equal(f.logRows().length, 0);
  });
}

test('integration AC2: missing quantity or units is refused with nothing saved', async (t) => {
  const f = await fixture(t);
  const { quantityDispensed, quantityUnits, ...noQuantity } = bup;
  assert.match(await f.store.prescriptionProblem({ id: 'visit', medications: [noQuantity] }), /quantity dispensed and units/);
  const { id } = await f.propose({ medications: [{ ...noQuantity, quantityDispensed }] });
  await assert.rejects(f.gate.approve('s1', id, VET), /quantityDispensed and quantityUnits together/);
  assert.deepEqual(await f.meds(), []);
  assert.equal(f.logRows().length, 0);
});

test('integration AC5: a direct write with no prescriber approval is refused, even for a manual entry', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [bup] }, { source: 'ui', reviewer: VET }), /needs prescriber-only approval/);
  // Trusted context is required: forged server fields in the entry do not help.
  await assert.rejects(f.store.upsertVisit({ id: 'visit', medications: [{ ...bup, deaSchedule: null, deaRegistration: 'AN1234563' }] }, { source: 'ui' }), /needs prescriber-only approval/);
  assert.deepEqual(await f.meds(), []);
  assert.equal(f.logRows().length, 0);
});

test('integration AC2/AC3: an approved scheduled entry is completed by the server and writes exactly one chained log row', async (t) => {
  const f = await fixture(t);
  const first = await f.propose({ medications: [{ ...bup, deaSchedule: 'V', deaRegistration: 'XX0000000' }, { name: 'Carprofen', dosage: '4 mg/kg', frequency: 'daily', route: 'oral', instructions: 'With food' }] });
  assert.equal(await f.gate.approve('s1', first.id, VET), true);
  const saved = (await first.done).record.medications;
  assert.equal(saved[0].deaSchedule, 'III');
  assert.equal(saved[0].deaRegistration, 'AN1234563');
  assert.equal(saved[0].prescribedBy, 'Dr. Priya Nair');
  for (const field of ['ownerName', 'prescribedAt', 'location']) assert.ok(saved[0][field], field);
  assert.equal(saved[1].deaSchedule, undefined);
  assert.equal(saved[1].deaRegistration, undefined);

  const rows = f.logRows();
  assert.equal(rows.length, 1);
  const [row] = rows;
  const event = (await f.store.listAuditEvents()).find((e) => e.action === 'visit.update');
  assert.equal(row.event_id, event.eventId, 'same transaction as the visit write');
  assert.deepEqual({ ...row, seq: undefined, entry_id: undefined, hash: undefined }, {
    seq: undefined, entry_id: undefined, hash: undefined, visit_id: 'visit', patient_id: 'p1', drug_name: 'Buprenorphine 0.3 mg/mL', fda_reference: null,
    schedule: 'III', quantity: 5, units: 'mL', prescribed_by: 'Dr. Priya Nair', dea_registration: 'AN1234563',
    prescribed_at: saved[0].prescribedAt, approved_by: 'vet', event_id: event.eventId, prev_hash: GENESIS_HASH,
  });
  const { seq, hash, ...covered } = row;
  assert.equal(hash, controlledLogHash(row.prev_hash, covered));

  const second = await f.propose({ medications: [{ ...bup, name: 'Ketamine', quantityDispensed: 2, quantityUnits: 'mL' }] });
  assert.equal(await f.gate.approve('s1', second.id, VET), true);
  const chained = f.logRows();
  assert.equal(chained.length, 2);
  assert.equal(chained[1].prev_hash, chained[0].hash);
  assert.equal(chained[1].schedule, 'III');
  assert.deepEqual(await f.store.verifyControlledSubstanceLog(), { ok: true, count: 2 });
  assert.equal((await f.store.listControlledSubstanceLog({ from: '2000-01-01', to: '2099-12-31', drug: 'ketamine' })).length, 1);
});

test('integration AC3: an injected log-write failure saves nothing', async (t) => {
  let fail = true;
  const f = await fixture(t, { hooks: { beforeControlledSubstanceLog() { if (fail) throw new Error('log write failed'); } } });
  const before = (await f.store.listAuditEvents()).length;
  const { id } = await f.propose({ medications: [bup] });
  const afterProposal = (await f.store.listAuditEvents()).length;
  await assert.rejects(f.gate.approve('s1', id, VET), /log write failed/);
  assert.deepEqual(await f.meds(), []);
  assert.equal(f.logRows().length, 0);
  assert.equal((await f.store.listAuditEvents()).filter((e) => e.action === 'visit.update').length, 0);
  assert.ok(afterProposal >= before);
  fail = false;
  const retry = await f.propose({ medications: [bup] });
  assert.equal(await f.gate.approve('s1', retry.id, VET), true);
  assert.equal(f.logRows().length, 1);
});

test('integration AC3: triggers block update and delete of the log', async (t) => {
  const f = await fixture(t);
  const { id } = await f.propose({ medications: [bup] });
  await f.gate.approve('s1', id, VET);
  const db = new DatabaseSync(path.join(f.directory, 'memory', AUTHORITY_FILE));
  t.after(() => db.close());
  assert.throws(() => db.exec("UPDATE controlled_substance_log SET quantity = 500"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM controlled_substance_log'), /append-only/);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'controlled_substance_schema_version'").get().value, '1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM controlled_substance_log').get().n, 1);
});

test('integration AC5: local development mode keeps its local approval path and records the local approver', async (t) => {
  const f = await fixture(t);
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'cs-local-'));
  t.after(() => rm(rosterDir, { recursive: true, force: true }));
  await writeFile(path.join(rosterDir, 'vets.json'), JSON.stringify([nair]));
  f.gate.configurePrescribers({ env: {}, roster: createVeterinarianRoster({ path: path.join(rosterDir, 'vets.json') }) });
  const { id } = await f.propose({ medications: [bup] });
  const status = await f.gate.prescriberStatus(id, { type: 'anonymous', id: null, clinicId: null, role: null });
  assert.equal(status.prescriberOnly, true);
  assert.match(status.approvalMessage, /Local development approval/);
  assert.equal(await f.gate.approve('s1', id, { type: 'anonymous', id: null, clinicId: 'north', role: null }), true);
  const [row] = f.logRows();
  assert.equal(row.approved_by, 'local-development');
});
