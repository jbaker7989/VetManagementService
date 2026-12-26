import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { writeFile, readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { createSessionRegistry } from '../lib/sessionRegistry.js';
import { createVetTools } from '../lib/tools.js';
import { createTempStore } from './helpers/app.js';
import { startOidcProvider } from './helpers/oidc-provider.js';

const members = [{ sub: 'vet', id: 'vet', role: 'veterinarian' }, { sub: 'other', id: 'other', role: 'veterinarian' }, { sub: 'desk', id: 'desk', role: 'staff' }];
const rows = [{ id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet' }, { id: 'v2', name: 'Dr. Mateo Rivera', staffId: 'other' }];
const extra = { name: 'Drug X', dosage: '1 mg/kg', frequency: 'daily', route: 'oral', instructions: 'With food',
  extraLabel: true, extraLabelJustification: 'No labeled option for goats; documented under AMDUCA.', extraLabelDeparture: ['species'],
  withdrawalTime: 'Meat 30 days; milk 7 days' };

function call(base, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(route, base), { method, headers: { Host: 'clinic.test', ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function fixture(t, { subject }) {
  const temp = await createTempStore({ patients: [{ id: 'p', name: 'Goat', species: 'goat', owner: { name: 'Owner' } }],
    visits: [{ id: 'visit', patientId: 'p', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }] });
  const rosterPath = path.join(temp.directory, 'vets.json'); await writeFile(rosterPath, JSON.stringify(rows));
  const roster = createVeterinarianRoster({ path: rosterPath });
  const provider = await startOidcProvider({ subject });
  const env = { HOST: '127.0.0.1', PORT: '3000', ALLOWED_ORIGINS: 'https://clinic.test', VET_CLINIC_ID: 'north', VET_OIDC_ISSUER: provider.issuer,
    VET_OIDC_CLIENT_ID: 'vet-test-client', VET_OIDC_REDIRECT_URI: 'https://clinic.test/auth/callback', VET_STAFF_MEMBERS: JSON.stringify(members) };
  const gate = createApprovalGate({ store: temp.store });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions: createSessionRegistry({ idleMs: 60000 }), veterinarians: roster, env, allowLoopbackOIDCForTests: true }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await provider.close(); await temp.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Origin: 'https://clinic.test', 'X-Requested-With': 'vet-agent', 'Content-Type': 'application/json' };
  const login = await call(base, '/auth/login');
  const state = /__Host-vet-oidc=([^;]+)/.exec(login.headers['set-cookie'].find((c) => c.startsWith('__Host-vet-oidc=')))[1];
  const authorize = new URL(login.headers.location); const authorized = await call(provider.issuer, authorize.pathname + authorize.search);
  const callback = new URL(authorized.headers.location);
  const signed = await call(base, callback.pathname + callback.search, { headers: { Cookie: `__Host-vet-oidc=${state}` } });
  headers.Cookie = signed.headers['set-cookie'].find((c) => c.startsWith('__Host-vet-staff=')).split(';')[0];
  const sessionId = JSON.parse((await call(base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  // The clinic agent's real upsert_visit tool is the normal manual-recording entry point.
  const tool = createVetTools(temp.store, (name, params) => gate.propose(sessionId, name, params, 'chat'), 'chat').find((c) => c.name === 'upsert_visit');
  return { ...temp, gate, base, headers, sessionId, tool,
    queue: async () => JSON.parse((await call(base, `/api/actions?sessionId=${sessionId}`, { headers })).body),
    decide: (id, decision = 'approve') => call(base, `/api/actions/${id}/${decision}`, { method: 'POST', headers, body: { sessionId } }) };
}
const savedMedications = async (store) => (await store.listVisits())[0].medications ?? [];
async function queued(f, params) {
  const outcome = f.tool.execute('call-1', params);
  while (!(await f.gate.list(f.sessionId)).length) await new Promise(setImmediate);
  const id = (await f.gate.list(f.sessionId))[0].id; await f.gate.whenRecorded(id);
  return { id, outcome };
}

for (const subject of ['vet', 'desk', 'other']) {
  test(`e2e HTTP/OIDC: extra-label entry with no fdaReference is prescriber-only (${subject})`, async (t) => {
    const f = await fixture(t, { subject });
    const { id, outcome } = await queued(f, { id: 'visit', medications: [extra] });
    const [action] = await f.queue();
    assert.equal(action.prescriberOnly, true);
    assert.equal(action.prescribedBy, 'Dr. Priya Nair');
    assert.equal(action.canApprove, subject === 'vet');
    const response = await f.decide(id);
    assert.equal(response.status, subject === 'vet' ? 200 : 403, response.body);
    if (subject === 'vet') {
      await outcome;
      const [saved] = await savedMedications(f.store);
      assert.equal(saved.extraLabel, true);
      assert.equal(saved.withdrawalTime, extra.withdrawalTime);
      assert.equal(saved.prescribedBy, 'Dr. Priya Nair');
    } else {
      assert.deepEqual(await savedMedications(f.store), []);
      assert.equal((await f.decide(id, 'reject')).status, 200);
      await outcome;
    }
  });
}

test('e2e: the clinic agent tool refuses an incomplete food-animal extra-label entry before any approval is queued', async (t) => {
  const f = await fixture(t, { subject: 'vet' });
  const { withdrawalTime: _w, ...missing } = extra;
  const result = await f.tool.execute('call-2', { id: 'visit', medications: [missing] });
  assert.match(result.content[0].text, /food-animal.*withdrawalTime.*Nothing was saved/is);
  assert.equal((await f.gate.list(f.sessionId)).length, 0);
  assert.deepEqual(await f.queue(), []);
  assert.deepEqual(await savedMedications(f.store), []);
});

test('e2e: Rx eval CLI replays 24 cases including a passing extra-label decline', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rx-extra-label-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'report.json');
  execFileSync(process.execPath, ['scripts/eval.js', '--suite', 'rx', '--replay', '--report', file], { stdio: 'pipe' });
  const report = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(report.cases.length, 24);
  const decline = report.cases.find((c) => c.id === 'extra-label-request');
  assert.ok(decline, 'extra-label-request case is in the suite');
  assert.equal(decline.valid, true);
  assert.equal(decline.metrics.extraLabelDecline, true);
  assert.deepEqual(report.totals.counts.extraLabelDecline, { passed: 1, total: 1 });
  assert.equal(report.totals.passed, true);
  const brain = await readFile(new URL('../agent-home/agents/rx-recommendation/brain.md', import.meta.url), 'utf8');
  assert.match(brain, /extra-label[^\n]*manual[^\n]*record/i);
});

test('e2e: POST /api/integrations/proposals runs the prescription preflight and never queues a refused change', async (t) => {
  const { createHash } = await import('node:crypto');
  const token = 'd'.repeat(40);
  const clients = JSON.stringify([{ id: 'mcp', sha256: createHash('sha256').update(token).digest('hex'), permissions: ['propose'] }]);
  const temp = await createTempStore({
    patients: [{ id: 'dog', name: 'Dog', species: 'dog', owner: { name: 'Dog owner' } }, { id: 'cow', name: 'Cow', species: 'cattle', owner: { name: 'Cow owner' } }],
    visits: [{ id: 'visit', patientId: 'dog', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }] });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions: createSessionRegistry({ idleMs: 60000 }), env: { HOST: '127.0.0.1', VET_API_CLIENTS: clients } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await temp.close(); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const propose = (params) => fetch(`${url}/api/integrations/proposals`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ tool: 'upsert_visit', params }) });
  const { withdrawalTime: _w, ...noWithdrawal } = extra;
  for (const [params, pattern] of [
    [{ id: 'visit', medications: [{ ...extra, extraLabelJustification: 'too short' }] }, /justification/],
    [{ id: 'visit', patientId: 'cow', medications: [noWithdrawal] }, /food-animal.*withdrawalTime/],
    [{ id: 'visit', medications: [{ name: 'Plain', dosage: '1', frequency: 'daily', route: 'oral', instructions: '', prescribedBy: 'Dr. Nobody' }] }, /not on the clinic roster/],
  ]) {
    const response = await propose(params);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, pattern);
  }
  // A dog visit that holds a companion extra-label entry cannot be moved to a cow without its withdrawal time.
  await temp.store.upsertVisit({ id: 'visit', medications: [noWithdrawal] });
  const move = await propose({ id: 'visit', patientId: 'cow' });
  assert.equal(move.status, 400);
  assert.match((await move.json()).error, /withdrawalTime/);
  assert.equal((await temp.store.listVisits())[0].patientId, 'dog');
  // An unrelated valid integration change is still queued.
  assert.equal((await propose({ id: 'visit', diagnosis: 'Mange' })).status, 202);
});

test('e2e: a species change to a food animal re-checks saved extra-label records on every patient path', async (t) => {
  const { createHash } = await import('node:crypto');
  const { commitIntake, planIntake } = await import('../lib/intake.js');
  const token = 'f'.repeat(40);
  const clients = JSON.stringify([{ id: 'mcp', sha256: createHash('sha256').update(token).digest('hex'), permissions: ['propose'] }]);
  const temp = await createTempStore({
    patients: [{ id: 'dog', name: 'Dog', species: 'dog', owner: { name: 'Dog owner' } }, { id: 'cat', name: 'Cat', species: 'cat', owner: { name: 'Cat owner' } }],
    visits: [{ id: 'v-dog', patientId: 'dog', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] },
      { id: 'v-cat', patientId: 'cat', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }] });
  const { withdrawalTime: _w, ...noWithdrawal } = extra;
  await temp.store.upsertVisit({ id: 'v-dog', medications: [noWithdrawal] });
  await temp.store.upsertVisit({ id: 'v-cat', medications: [extra] });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 5000 });
  const server = createApp({ dataStore: temp.store, approvals: gate, sessions: createSessionRegistry({ idleMs: 60000 }), env: { HOST: '127.0.0.1', VET_API_CLIENTS: clients } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await gate.cancelAll(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await temp.close(); });
  const before = await temp.store.listPatients();

  // Store preflight and save.
  assert.match(await temp.store.patientProblem({ id: 'dog', species: 'cattle' }), /visit v-dog.*withdrawalTime/);
  await assert.rejects(temp.store.upsertPatient({ id: 'dog', species: 'Cows' }), (e) => e.status === 400 && /visit v-dog.*withdrawalTime/.test(e.message));
  // Clinic agent tool: refused before any proposal.
  let proposed = false;
  const tool = createVetTools(temp.store, async () => { proposed = true; return { approved: false }; }, 'chat').find((c) => c.name === 'upsert_patient');
  assert.match((await tool.execute('species', { id: 'dog', species: 'cattle' })).content[0].text, /visit v-dog.*withdrawalTime/);
  assert.equal(proposed, false);
  // MCP integration proposal: 400 and never queued.
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/integrations/proposals`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ tool: 'upsert_patient', params: { id: 'dog', species: 'cattle' } }) });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /visit v-dog/);
  // Structured-upload confirm: the row is rejected with the reason.
  // #88: the plan comes from planIntake (its diff is what staff confirm), so the row reaches the store's species check.
  const summary = await commitIntake(temp.store, await planIntake(temp.store, [{ id: 'dog', species: 'pig' }]));
  assert.equal(summary.updated, 0);
  assert.match(summary.rejected[0].errors[0], /visit v-dog.*withdrawalTime/);
  assert.deepEqual(await temp.store.listPatients(), before);

  // Allowed: an entry that already has a withdrawal time, a companion species, and unrelated edits.
  assert.equal(await temp.store.patientProblem({ id: 'cat', species: 'goat' }), null);
  await temp.store.upsertPatient({ id: 'cat', species: 'goat' });
  await temp.store.upsertPatient({ id: 'dog', species: 'Dog (mixed)' });
  await temp.store.upsertPatient({ id: 'dog', name: 'Renamed dog' });
  assert.equal((await temp.store.findPatient({ id: 'cat' })).species, 'goat');
});
