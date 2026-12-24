import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTempStore } from './helpers/app.js';
import { extraLabelProblem } from '../lib/extraLabel.js';
import { createVetTools } from '../lib/tools.js';

const extra = {
  name: 'Synthetic extra-label drug', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: '',
  extraLabel: true, extraLabelJustification: 'Synthetic justification for a different indication.',
  extraLabelDeparture: ['indication'],
};

async function fixture(t) {
  const temp = await createTempStore({
    patients: [
      { id: 'dog', name: 'Synthetic dog', species: 'dog', owner: { name: 'Synthetic dog owner' } },
      { id: 'cow', name: 'Synthetic cow', species: 'bovine', owner: { name: 'Synthetic cow owner' } },
    ],
    visits: [{ id: 'visit', patientId: 'dog', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
  });
  t.after(() => temp.close());
  await temp.store.checkReady();
  return temp;
}

test('review #52 unit: exact justification and withdrawal boundaries, and malformed withdrawal types', () => {
  for (const length of [20, 1000]) {
    for (const withdrawalLength of [1, 200]) {
      assert.equal(extraLabelProblem([{ ...extra, extraLabelJustification: 'x'.repeat(length), withdrawalTime: 'x'.repeat(withdrawalLength) }], { species: 'cow' }), null);
    }
  }
  for (const withdrawalTime of [null, 0, false, {}, [], '', '   ', 'x'.repeat(201)]) {
    assert.match(extraLabelProblem([{ ...extra, withdrawalTime }], { species: 'cow' }), /withdrawalTime/);
  }
});

test('review #52 integration: one invalid medication rolls back all medications and unrelated visit fields', async (t) => {
  const { store } = await fixture(t);
  const before = await store.listVisits();
  const events = await store.listAuditEvents();
  const changes = await store.listChanges();
  await assert.rejects(store.upsertVisit({ id: 'visit', diagnosis: 'Must not persist', medications: [extra, { ...extra, extraLabelDeparture: [] }] }), /extraLabelDeparture/);
  assert.deepEqual(await store.listVisits(), before);
  assert.deepEqual(await store.listAuditEvents(), events);
  assert.deepEqual(await store.listChanges(), changes);
});

test('review #52 integration: audit insert failure rolls back a complete extra-label record and its request', async (t) => {
  const { store, directory } = await fixture(t);
  const db = new DatabaseSync(path.join(directory, 'memory', 'vetscribe.sqlite'));
  t.after(() => db.close());
  const before = await store.listVisits();
  const events = await store.listAuditEvents();
  const changes = await store.listChanges();
  db.exec("CREATE TRIGGER review_extra_label_outage BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'synthetic audit outage'); END;");
  const fields = { id: 'visit', medications: [extra] };
  const context = { requestId: 'review-extra-label-rollback' };
  await assert.rejects(store.upsertVisit(fields, context));
  assert.deepEqual(await store.listVisits(), before);
  assert.deepEqual(await store.listAuditEvents(), events);
  assert.deepEqual(await store.listChanges(), changes);
  db.exec('DROP TRIGGER review_extra_label_outage');
  await store.upsertVisit(fields, context);
  assert.equal((await store.listVisits())[0].medications.length, 1);
});

test('review #52 integration: concurrent repeat request saves one extra-label record with trusted server fields', async (t) => {
  const { store } = await fixture(t);
  const fields = { id: 'visit', medications: [{ ...extra, ownerName: 'Forged owner', prescribedAt: '1900-01-01', location: 'Forged location' }] };
  const context = { requestId: 'review-extra-label-repeat' };
  await Promise.all([store.upsertVisit(fields, context), store.upsertVisit(fields, context)]);
  const [saved] = (await store.listVisits())[0].medications;
  assert.equal((await store.listVisits())[0].medications.length, 1);
  assert.equal(saved.ownerName, 'Synthetic dog owner');
  assert.notEqual(saved.location, 'Forged location');
  assert.match(saved.prescribedAt, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.notEqual(saved.prescribedAt, '1900-01-01');
  assert.equal((await store.listAuditEvents()).filter(e => e.requestId === context.requestId).length, 1);
});

test('review #52 integration: changing a dog visit to a food-animal patient requires withdrawal time at save', async (t) => {
  const { store } = await fixture(t);
  const before = await store.listVisits();
  await assert.rejects(store.upsertVisit({ id: 'visit', patientId: 'cow', medications: [extra] }), /withdrawalTime/);
  assert.deepEqual(await store.listVisits(), before);
});

test('review #52 tool: changing a dog visit to a food-animal patient refuses before queuing approval', async (t) => {
  const { store } = await fixture(t);
  let proposed = false;
  const tool = createVetTools(store, async () => { proposed = true; return { approved: false }; }, 'chat').find(t => t.name === 'upsert_visit');
  const result = await tool.execute('review-reassign', { id: 'visit', patientId: 'cow', medications: [extra] });
  assert.equal(proposed, false, 'an incomplete food-animal prescription must not reach the approval queue');
  assert.match(result.content[0].text, /withdrawalTime/);
});
