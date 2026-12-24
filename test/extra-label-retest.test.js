// Round 5 re-test of #52 (Claude tester): probes around the patient-reassignment fix in bb4f4d5.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createTempStore } from './helpers/app.js';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createSessionRegistry } from '../lib/sessionRegistry.js';
import { createVetTools } from '../lib/tools.js';

const extra = {
  name: 'Synthetic extra-label drug', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: '',
  extraLabel: true, extraLabelJustification: 'Synthetic justification for a different indication.',
  extraLabelDeparture: ['indication'],
};
const withWithdrawal = { ...extra, withdrawalTime: 'Meat 28 days; milk 96 hours' };

async function fixture(t, visits = [{ id: 'visit', patientId: 'dog', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }]) {
  const temp = await createTempStore({
    patients: [
      { id: 'dog', name: 'Synthetic dog', species: 'dog', owner: { name: 'Synthetic dog owner' } },
      { id: 'cow', name: 'Synthetic cow', species: 'bovine', owner: { name: 'Synthetic cow owner' } },
    ],
    visits,
  });
  t.after(() => temp.close());
  await temp.store.checkReady();
  return temp;
}
const snapshot = async (store) => ({ visits: await store.listVisits(), changes: await store.listChanges() });

test('re-test #52 integration: an update with no patientId change still uses the visit\'s food-animal patient', async (t) => {
  const { store } = await fixture(t, [{ id: 'visit', patientId: 'cow', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }]);
  const before = await snapshot(store);
  assert.match(await store.prescriptionProblem({ id: 'visit', medications: [extra] }), /food-animal.*withdrawalTime/);
  await assert.rejects(store.upsertVisit({ id: 'visit', diagnosis: 'Must not persist', medications: [extra] }), /withdrawalTime/);
  assert.deepEqual(await snapshot(store), before);
  // Moving a food-animal visit to a companion animal relaxes the rule for the destination patient only.
  await store.upsertVisit({ id: 'visit', patientId: 'dog', medications: [extra] });
  const visit = (await store.listVisits())[0];
  assert.equal(visit.patientId, 'dog');
  assert.equal(visit.medications[0].ownerName, 'Synthetic dog owner');
});

test('re-test #52 integration: reassignment to a missing patient is refused with nothing saved', async (t) => {
  const { store } = await fixture(t);
  const before = await snapshot(store);
  for (const patientId of ['no-such-patient', '']) {
    const fields = { id: 'visit', patientId, medications: [withWithdrawal] };
    assert.match(await store.prescriptionProblem(fields), /patient record was not found/);
    await assert.rejects(store.upsertVisit(fields), /patient record was not found/);
    // Without a withdrawal time the unknown species fails closed first.
    assert.match(await store.prescriptionProblem({ ...fields, medications: [extra] }), /species is not recorded.*withdrawalTime/);
  }
  assert.deepEqual(await snapshot(store), before);
});

test('re-test #52 integration: a new visit uses its own patientId for the food-animal rule', async (t) => {
  const { store } = await fixture(t);
  const before = await snapshot(store);
  assert.match(await store.prescriptionProblem({ patientId: 'cow', medications: [extra] }), /food-animal.*withdrawalTime/);
  await assert.rejects(store.upsertVisit({ patientId: 'cow', assignedVeterinarian: 'Dr. Priya Nair', medications: [extra] }), /withdrawalTime/);
  await assert.rejects(store.upsertVisit({ assignedVeterinarian: 'Dr. Priya Nair', medications: [withWithdrawal] }), /patient record was not found/);
  assert.deepEqual(await snapshot(store), before);
  const saved = await store.upsertVisit({ patientId: 'cow', assignedVeterinarian: 'Dr. Priya Nair', medications: [withWithdrawal] });
  const created = (await store.listVisits()).find((v) => v.id !== 'visit');
  assert.ok(saved);
  assert.equal(created.patientId, 'cow');
  assert.equal(created.medications[0].ownerName, 'Synthetic cow owner');
});

// FAILS (bug): the reassignment check only runs when the change carries new medications, so a visit that
// already holds a companion-animal extra-label record (no withdrawal time) can be moved to a food animal.
test('re-test #52 integration: reassigning a visit holding an extra-label record to a food animal requires its withdrawal time', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  const before = await snapshot(store);
  await assert.rejects(store.upsertVisit({ id: 'visit', patientId: 'cow' }), /withdrawalTime/,
    'a food-animal visit must never hold an extra-label record without a withdrawal time');
  assert.deepEqual(await snapshot(store), before);
});

// FAILS (bug): same bypass through the agent tool; with no new medications the preflight is skipped and the
// reassignment is queued for approval.
test('re-test #52 tool: reassigning a visit holding an extra-label record to a food animal is refused before queuing', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  let proposed = false;
  const tool = createVetTools(store, async () => { proposed = true; return { approved: false }; }, 'chat').find((x) => x.name === 'upsert_visit');
  const result = await tool.execute('retest-reassign-existing', { id: 'visit', patientId: 'cow' });
  assert.equal(proposed, false, 'the reassignment must not reach the approval queue');
  assert.match(result.content[0].text, /withdrawalTime/);
});

test('re-test #52 tool: a reassigning change with a complete entry is queued; one without withdrawal time is not', async (t) => {
  const { store } = await fixture(t);
  const proposals = [];
  const tool = createVetTools(store, async (name, params) => { proposals.push({ name, params }); return { approved: false }; }, 'chat')
    .find((x) => x.name === 'upsert_visit');
  const refused = await tool.execute('retest-missing', { id: 'visit', patientId: 'cow', medications: [extra] });
  assert.match(refused.content[0].text, /food-animal.*withdrawalTime/);
  assert.equal(proposals.length, 0);
  await tool.execute('retest-complete', { id: 'visit', patientId: 'cow', medications: [withWithdrawal] });
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].params.patientId, 'cow');
});

const token = 'c'.repeat(40);
const machineClients = JSON.stringify([{ id: 'mcp', sha256: createHash('sha256').update(token).digest('hex'), permissions: ['propose'] }]);
async function waitFor(fn) {
  for (let n = 0; n < 300; n++) { const value = await fn(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('Timed out');
}

// Updated with the #52 integration preflight fix: the proposal that the approval could never save is now
// refused with 400 at submission and never reaches the staff queue (originally it was queued, approved and failed).
test('re-test #52 e2e: an MCP proposal reassigning to a food animal without withdrawal time is refused before queuing', async (t) => {
  const temp = await fixture(t);
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  const sessions = createSessionRegistry({ idleMs: 60000 });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions, env: { HOST: '127.0.0.1', VET_API_CLIENTS: machineClients } })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (route, body, headers) => fetch(url + route, { method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const machine = (route, body) => send(route, body, { Authorization: `Bearer ${token}` });
  const browser = (route, body) => send(route, body, { Origin: url, 'X-Requested-With': 'vet-agent' });
  const sessionId = (await (await browser('/api/session', {})).json()).sessionId;
  const before = await snapshot(temp.store);

  const response = await machine('/api/integrations/proposals', { tool: 'upsert_visit', params: { id: 'visit', patientId: 'cow', medications: [extra] } });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /food-animal.*withdrawalTime/);
  assert.deepEqual(await (await browser(`/api/actions?sessionId=${sessionId}`)).json(), []);
  assert.deepEqual(await snapshot(temp.store), before);

  // A complete entry is still queued and needs prescriber sign-off.
  const queued = await machine('/api/integrations/proposals', { tool: 'upsert_visit', params: { id: 'visit', patientId: 'cow', medications: [withWithdrawal] } });
  assert.equal(queued.status, 202);
  const { id } = await queued.json();
  const action = await waitFor(async () => (await (await browser(`/api/actions?sessionId=${sessionId}`)).json()).find((a) => a.id === id));
  assert.equal(action.prescriberOnly, true, 'an extra-label entry always needs prescriber sign-off');
});
