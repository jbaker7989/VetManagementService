import test from 'node:test';
import assert from 'node:assert/strict';
import { createTempStore } from './helpers/app.js';
import { createApprovalGate } from '../lib/approvalGate.js';

const justification = 'No labeled option for this species; literature supports this use.';
const extra = { name: 'Drug X', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: 'With food',
  extraLabel: true, extraLabelJustification: justification, extraLabelDeparture: ['species', 'dose'] };

async function storeFixture(t, species) {
  const temp = await createTempStore({
    patients: [{ id: 'p', name: 'Patient', species, owner: { name: 'Owner' } }],
    visits: [{ id: 'visit', patientId: 'p', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
  });
  t.after(() => temp.close());
  return temp;
}
const medicationsOf = async (store) => (await store.listVisits()).find((v) => v.id === 'visit').medications ?? [];

for (const [label, species, entry, pattern] of [
  ['missing justification', 'dog', { ...extra, extraLabelJustification: undefined }, /justification/i],
  ['short justification', 'dog', { ...extra, extraLabelJustification: 'Because I said so' }, /justification.*20 to 1000/i],
  ['missing departure', 'dog', { ...extra, extraLabelDeparture: undefined }, /extraLabelDeparture/],
  ['food animal without withdrawal time', 'Bovine', extra, /food-animal.*withdrawalTime/i],
  ['fields without extraLabel: true', 'dog', { ...extra, extraLabel: undefined }, /extraLabel: true/],
]) {
  test(`integration: SQLite store refuses ${label} and saves nothing`, async (t) => {
    const { store } = await storeFixture(t, species);
    const before = await store.listChanges?.().catch(() => null);
    await assert.rejects(store.upsertVisit({ id: 'visit', medications: [entry] }),
      (error) => error.code === 'PRESCRIPTION_RECORD_INCOMPLETE' && pattern.test(error.message) && /Nothing was saved/.test(error.message));
    assert.deepEqual(await medicationsOf(store), []);
    if (before) assert.deepEqual(await store.listChanges(), before);
    // The read-only preflight used before an approval is queued gives the same refusal.
    assert.match(await store.prescriptionProblem({ id: 'visit', medications: [entry] }), pattern);
  });
}

test('integration: complete extra-label entries persist with their fields and FDA record', async (t) => {
  const { store } = await storeFixture(t, 'dairy cow');
  const entry = { ...extra, withdrawalTime: 'Meat 28 days; milk 96 hours (extended, AMDUCA)' };
  assert.equal(await store.prescriptionProblem({ id: 'visit', medications: [entry] }), null);
  await store.upsertVisit({ id: 'visit', medications: [entry] });
  const [saved] = await medicationsOf(store);
  assert.equal(saved.extraLabel, true);
  assert.equal(saved.extraLabelJustification, justification);
  assert.deepEqual(saved.extraLabelDeparture, ['species', 'dose']);
  assert.equal(saved.withdrawalTime, entry.withdrawalTime);
  assert.equal(saved.prescribedBy, 'Dr. Priya Nair');
  assert.equal(saved.ownerName, 'Owner');
  assert.ok(saved.prescribedAt);
});

test('integration: companion-animal extra-label entry needs no withdrawal time; legacy history is untouched', async (t) => {
  const { store } = await storeFixture(t, 'cat');
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  await store.upsertVisit({ id: 'visit', diagnosis: 'Unrelated edit' });
  const meds = await medicationsOf(store);
  assert.equal(meds.length, 1);
  assert.equal(meds[0].extraLabel, true);
  assert.equal(meds[0].withdrawalTime, undefined);
});

test('integration: approval gate requires prescriber sign-off for an extra-label entry without fdaReference', async (t) => {
  const { store } = await storeFixture(t, 'dog');
  const gate = createApprovalGate({ store });
  t.after(() => gate.cancelAll());
  const roster = { list: async () => [{ id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet' }, { id: 'v2', name: 'Dr. Mateo Rivera', staffId: 'other' }] };
  const env = { VET_CLINIC_ID: 'north', VET_STAFF_MEMBERS: JSON.stringify([{ sub: 'vet', id: 'vet', role: 'veterinarian' }, { sub: 'other', id: 'other', role: 'veterinarian' }]) };
  gate.configurePrescribers({ env, roster });
  const done = gate.propose('s', 'upsert_visit', { id: 'visit', medications: [extra] }, 'chat');
  while (!(await gate.list('s')).length) await new Promise(setImmediate);
  const id = (await gate.list('s'))[0].id;
  await gate.whenRecorded(id);
  const other = { type: 'staff', id: 'other', clinicId: 'north', role: 'veterinarian' };
  const status = await gate.prescriberStatus(id, other);
  assert.equal(status.prescriberOnly, true);
  assert.equal(status.prescribedBy, 'Dr. Priya Nair');
  assert.equal(status.canApprove, false);
  await assert.rejects(gate.approve('s', id, other), { code: 'PRESCRIBER_REQUIRED' });
  assert.deepEqual(await medicationsOf(store), []);
  assert.equal(await gate.approve('s', id, { type: 'staff', id: 'vet', clinicId: 'north', role: 'veterinarian' }), true);
  const outcome = await done;
  assert.equal(outcome.approved, true);
  assert.equal((await medicationsOf(store))[0].prescribedBy, 'Dr. Priya Nair');
});

test('integration: a change that reassigns the visit completes prescriptions for the new patient', async (t) => {
  const temp = await createTempStore({
    patients: [{ id: 'dog', name: 'Dog', species: 'dog', owner: { name: 'Dog owner' } },
      { id: 'cow', name: 'Cow', species: 'Bovine', owner: { name: 'Cow owner' } }],
    visits: [{ id: 'visit', patientId: 'dog', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
  });
  t.after(() => temp.close());
  const missing = { id: 'visit', patientId: 'cow', medications: [extra] };
  assert.match(await temp.store.prescriptionProblem(missing), /food-animal.*withdrawalTime/);
  await assert.rejects(temp.store.upsertVisit(missing), /withdrawalTime/);
  const entry = { ...extra, withdrawalTime: 'Meat 28 days' };
  assert.equal(await temp.store.prescriptionProblem({ ...missing, medications: [entry] }), null);
  await temp.store.upsertVisit({ ...missing, medications: [entry] });
  const visit = (await temp.store.listVisits())[0];
  assert.equal(visit.patientId, 'cow');
  assert.equal(visit.medications[0].ownerName, 'Cow owner');
  // An ordinary (pre-#52) prescription is completed with the new patient's owner too.
  await temp.store.upsertVisit({ id: 'visit', patientId: 'dog', medications: [{ name: 'Plain', dosage: '1', frequency: 'daily', route: 'oral', instructions: '' }] });
  assert.equal((await temp.store.listVisits())[0].medications[1].ownerName, 'Dog owner');
});

test('integration: the preflight and the save agree for every move/stay, food/companion and withdrawal combination', async (t) => {
  const outcomes = [];
  for (const move of ['stay', 'move-only', 'move-with-new-entry']) {
    for (const destination of ['cow', 'cat']) {
      for (const withWithdrawal of [true, false]) {
        const entry = withWithdrawal ? { ...extra, withdrawalTime: 'Meat 28 days' } : extra;
        const start = move === 'stay' ? destination : 'dog';
        const temp = await createTempStore({
          patients: [{ id: 'dog', name: 'Dog', species: 'dog', owner: { name: 'Dog owner' } },
            { id: 'cat', name: 'Cat', species: 'cat', owner: { name: 'Cat owner' } },
            { id: 'cow', name: 'Cow', species: 'cattle', owner: { name: 'Cow owner' } }],
          visits: [{ id: 'visit', patientId: start, status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
        });
        t.after(() => temp.close());
        // A move-only change re-checks the entry already saved on the (companion) dog visit.
        if (move === 'move-only') await temp.store.upsertVisit({ id: 'visit', medications: [entry] });
        const fields = move === 'stay' ? { id: 'visit', medications: [entry] }
          : move === 'move-only' ? { id: 'visit', patientId: destination }
          : { id: 'visit', patientId: destination, medications: [entry] };
        const label = `${move} to ${destination}, withdrawal ${withWithdrawal}`;
        const expectedOk = destination === 'cat' || withWithdrawal;
        const preflight = await temp.store.prescriptionProblem(fields);
        const saved = await temp.store.upsertVisit(fields).then(() => true, (error) => {
          assert.equal(error.code, 'PRESCRIPTION_RECORD_INCOMPLETE', `${label}: ${error.message}`);
          return false;
        });
        assert.equal(preflight === null, saved, `${label}: preflight ${preflight} disagrees with the save`);
        assert.equal(saved, expectedOk, label);
        if (!expectedOk) assert.match(preflight, /withdrawalTime/, label);
        assert.equal((await temp.store.listVisits())[0].patientId, saved ? destination : start, label);
        outcomes.push(saved);
      }
    }
  }
  assert.equal(outcomes.length, 12);
});
