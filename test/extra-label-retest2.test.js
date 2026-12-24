// Round 5 re-test 2 of #52 (Claude tester): probes around 89c219a (patient moves re-check existing
// extra-label entries; integration proposals are preflighted).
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
const snapshot = async (store) => ({ visits: await store.listVisits(), changes: await store.listChanges() });
const tool = (store, proposals) => createVetTools(store, async (name, params) => { proposals.push({ name, params }); return { approved: false }; }, 'chat')
  .find((x) => x.name === 'upsert_visit');

test('re-test 2 #52 integration: moving a visit whose extra-label entry has withdrawalTime to a food animal succeeds', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [withWithdrawal, { name: 'Plain', dosage: '1', frequency: 'daily', route: 'oral', instructions: '' }] });
  assert.equal(await store.prescriptionProblem({ id: 'visit', patientId: 'cow' }), null);
  const proposals = [];
  await tool(store, proposals).execute('retest2-move-ok', { id: 'visit', patientId: 'cow' });
  assert.equal(proposals.length, 1, 'a valid move is queued');
  await store.upsertVisit({ id: 'visit', patientId: 'cow' });
  const visit = (await store.listVisits())[0];
  assert.equal(visit.patientId, 'cow');
  assert.equal(visit.medications.length, 2, 'existing entries are kept, never rewritten');
  // Re-sending the same patientId is not a move and needs nothing new.
  assert.equal(await store.prescriptionProblem({ id: 'visit', patientId: 'cow' }), null);
  await store.upsertVisit({ id: 'visit', patientId: 'cow', diagnosis: 'Unchanged patient' });
});

test('re-test 2 #52 integration: one incomplete existing entry among several blocks the move, nothing saved', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [withWithdrawal, extra] });
  const before = await snapshot(store);
  // A new complete entry in the same change cannot cover the old entry's missing withdrawal time.
  await assert.rejects(store.upsertVisit({ id: 'visit', patientId: 'cow', medications: [withWithdrawal] }), /withdrawalTime/);
  assert.deepEqual(await snapshot(store), before);
});

// Time of check vs time of use: a change that was valid when queued must still be refused at approval when the
// patient's species has since been recorded as a food animal (patientId unchanged).
test('re-test 2 #52 integration: species recorded as a food animal before approval refuses the queued new entry', async (t) => {
  const { store } = await fixture(t);
  const proposals = [];
  await tool(store, proposals).execute('retest2-toctou', { id: 'visit', medications: [extra] });
  assert.equal(proposals.length, 1, 'valid for a dog when queued');
  await store.upsertPatient({ id: 'dog', species: 'cattle' });
  const before = await snapshot(store);
  await assert.rejects(store.upsertVisit(proposals[0].params), /food-animal.*withdrawalTime/);
  assert.deepEqual(await snapshot(store), before);
});

// Low: an existing companion-animal extra-label record is not re-checked when the patient's own species is
// corrected to a food animal (patientId unchanged), so the patient ends up with an extra-label record that has
// no withdrawal time. Expected: refuse the species change (or require the withdrawal time) with nothing saved.
test('re-test 2 #52 integration: correcting a patient\'s species to a food animal re-checks its extra-label records', async (t) => {
  const { store } = await fixture(t);
  await store.upsertVisit({ id: 'visit', medications: [extra] });
  const before = await store.listPatients();
  await assert.rejects(store.upsertPatient({ id: 'dog', species: 'cattle' }), /withdrawalTime/,
    'a food-animal patient must not hold an extra-label record without a withdrawal time');
  assert.deepEqual(await store.listPatients(), before);
});

const token = 'e'.repeat(40);
const machineClients = JSON.stringify([{ id: 'mcp', sha256: createHash('sha256').update(token).digest('hex'), permissions: ['propose'] }]);
async function waitFor(fn) {
  for (let n = 0; n < 300; n++) { const value = await fn(); if (value) return value; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('Timed out');
}
async function server(t, temp) {
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  const app = createApp({ dataStore: temp.store, approvals: gate, sessions: createSessionRegistry({ idleMs: 60000 }),
    env: { HOST: '127.0.0.1', VET_API_CLIENTS: machineClients } }).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(async () => { await gate.cancelAll(); app.closeAllConnections(); await new Promise((r) => app.close(r)); });
  const url = `http://127.0.0.1:${app.address().port}`;
  const send = (route, body, headers) => fetch(url + route, { method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const machine = (route, body) => send(route, body, { Authorization: `Bearer ${token}` });
  const browser = (route, body) => send(route, body, { Origin: url, 'X-Requested-With': 'vet-agent' });
  const sessionId = (await (await browser('/api/session', {})).json()).sessionId;
  const queue = async () => (await browser(`/api/actions?sessionId=${sessionId}`)).json();
  const outcome = (id) => waitFor(async () => { const r = await (await machine(`/api/integrations/proposals/${id}`)).json(); return r.status !== 'pending' && r; });
  return { machine, browser, sessionId, queue, outcome };
}

test('re-test 2 #52 e2e: replaying a refused MCP proposal is refused every time and never queued', async (t) => {
  const temp = await fixture(t);
  const s = await server(t, temp);
  await temp.store.upsertVisit({ id: 'visit', medications: [extra] });
  const before = await snapshot(temp.store);
  for (const params of [{ id: 'visit', patientId: 'cow' }, { id: 'visit', patientId: 'cow' }, { id: 'visit', patientId: 'cow', diagnosis: 'Replay' }]) {
    const response = await s.machine('/api/integrations/proposals', { tool: 'upsert_visit', params });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /withdrawalTime/);
  }
  assert.deepEqual(await s.queue(), []);
  assert.deepEqual(await snapshot(temp.store), before);
});

test('re-test 2 #52 e2e: an approved MCP proposal is applied once; replaying the approval saves nothing more', async (t) => {
  const temp = await fixture(t);
  const s = await server(t, temp);
  const response = await s.machine('/api/integrations/proposals', { tool: 'upsert_visit', params: { id: 'visit', patientId: 'cow', medications: [withWithdrawal] } });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  await waitFor(async () => (await s.queue()).find((a) => a.id === id));
  assert.equal((await s.browser(`/api/actions/${id}/approve`, { sessionId: s.sessionId })).status, 200);
  assert.equal((await s.outcome(id)).status, 'approved');
  const after = await snapshot(temp.store);
  assert.equal(after.visits[0].patientId, 'cow');
  assert.equal(after.visits[0].medications.length, 1);
  const replay = await s.browser(`/api/actions/${id}/approve`, { sessionId: s.sessionId });
  assert.notEqual(replay.status, 200, 'a settled proposal cannot be approved again');
  assert.deepEqual(await snapshot(temp.store), after);
});

// Restores the approval-time defence the first re-test exercised: the store re-checks at approval, so a proposal
// that passed the preflight but became invalid before staff approved it saves nothing.
test('re-test 2 #52 e2e: an MCP proposal made invalid after queuing is not saved when approved', async (t) => {
  const temp = await fixture(t);
  const s = await server(t, temp);
  const response = await s.machine('/api/integrations/proposals', { tool: 'upsert_visit', params: { id: 'visit', medications: [extra] } });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  await waitFor(async () => (await s.queue()).find((a) => a.id === id));
  await temp.store.upsertPatient({ id: 'dog', species: 'goat' });
  const before = await snapshot(temp.store);
  await s.browser(`/api/actions/${id}/approve`, { sessionId: s.sessionId });
  assert.notEqual((await s.outcome(id)).status, 'approved');
  assert.deepEqual(await snapshot(temp.store), before);
});
