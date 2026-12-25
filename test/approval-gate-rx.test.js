import test from 'node:test';
import assert from 'node:assert/strict';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createTempStore } from './helpers/app.js';

test('Rx enqueue callback fires once after durable recording and before approval', async (t) => {
  const temp = await createTempStore({ patients: [{ id: 'p-rx', name: 'Dog', species: 'dog' }] });
  t.after(() => temp.close());
  let durable = false;
  let release;
  const workflow = { proposal: async () => { await new Promise((resolve) => { release = resolve; }); durable = true; return { eventId: 'recorded' }; }, proposalTerminal: async () => {} };
  const gate = createApprovalGate({ store: temp.store, workflow });
  let callbackCount = 0;
  let pendingId;
  const done = gate.propose('rx', 'upsert_patient', { id: 'p-rx', breed: 'Mixed' }, 'ui', undefined, {
    async onRecorded({ id }) { callbackCount++; assert.equal(durable, true); assert.ok((await gate.list('rx')).some((action) => action.id === id)); pendingId = id; },
  });
  while (!release) await new Promise(setImmediate);
  assert.equal(callbackCount, 0);
  release();
  await gate.whenRecorded((await gate.list('rx'))[0].id);
  assert.equal(callbackCount, 1);
  assert.equal((await temp.store.findPatient({ id: 'p-rx' })).breed, undefined);
  await gate.reject('rx', pendingId);
  assert.equal((await done).approved, false);
});

test('Rx enqueue failure rejects opted-in caller without callback or saved changes', async (t) => {
  const temp = await createTempStore({ patients: [{ id: 'p-rx', name: 'Dog', species: 'dog' }] });
  t.after(() => temp.close());
  const gate = createApprovalGate({ store: temp.store, workflow: { proposal: async () => { throw new Error('audit down'); } } });
  let called = false;
  await assert.rejects(gate.propose('rx', 'upsert_patient', { id: 'p-rx', breed: 'Mixed' }, 'ui', undefined, { onRecorded() { called = true; } }), /audit down/);
  assert.equal(called, false);
  assert.equal((await gate.list('rx')).length, 0);
  assert.equal((await temp.store.findPatient({ id: 'p-rx' })).breed, undefined);
});

test('legacy approval callers still receive a safe denial on audit failure', async (t) => {
  const temp = await createTempStore({ patients: [{ id: 'p-rx', name: 'Dog', species: 'dog' }] });
  t.after(() => temp.close());
  const gate = createApprovalGate({ store: temp.store, workflow: { proposal: async () => { throw new Error('audit down'); } } });
  assert.equal((await gate.propose('rx', 'upsert_patient', { id: 'p-rx', breed: 'Mixed' })).approved, false);
});
