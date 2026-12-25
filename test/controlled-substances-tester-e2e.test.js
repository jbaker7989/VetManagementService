// #51 MA-09 tester end-to-end edge cases (round 5, independent review): real HTTP, OIDC, SQLite store and gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { createApprovalGate } from '../lib/approvalGate.js';
import { createVeterinarianRoster } from '../lib/veterinarians.js';
import { createTempStore } from './helpers/app.js';
import { startOidcProvider } from './helpers/oidc-provider.js';
import { call, clinicEnv, serve, signIn } from './helpers/audit-history.js';
import { parseCsv } from '../lib/csv.js';

const members = [
  { sub: 'oidc|admin-1', id: 'admin-1', role: 'admin' },
  { sub: 'oidc|vet', id: 'vet', role: 'veterinarian' },
  { sub: 'oidc|desk', id: 'desk', role: 'staff' },
];
const roster = [{ id: 'v1', name: 'Dr. Priya Nair', staffId: 'vet', deaRegistration: 'AN1234563', deaExpiresAt: '2099-12-31' }];
const manual = { name: 'buprenorphine', dosage: '0.02 mg/kg', frequency: 'q8h', route: 'buccal', instructions: 'Cheek pouch',
  quantityDispensed: 3, quantityUnits: 'mL' };

async function fixture(t) {
  const rosterDir = await mkdtemp(path.join(os.tmpdir(), 'cs-edge-e2e-'));
  const rosterPath = path.join(rosterDir, 'vets.json');
  await writeFile(rosterPath, JSON.stringify(roster));
  const veterinarians = createVeterinarianRoster({ path: rosterPath });
  const temp = await createTempStore({
    patients: [{ id: 'p1', name: 'Rex', species: 'dog', owner: { name: 'Owner One' } }],
    visits: [{ id: 'visit', patientId: 'p1', status: 'checked-in', assignedVeterinarian: 'Dr. Priya Nair', medications: [] }],
    storeOptions: { veterinarians },
  });
  const claims = {};
  const provider = await startOidcProvider({ subject: 'oidc|vet', claims });
  const gate = createApprovalGate({ store: temp.store, timeoutMs: 60000 });
  const running = await serve(createApp({ dataStore: temp.store, approvals: gate, veterinarians,
    env: clinicEnv({ issuer: provider.issuer, members }), allowLoopbackOIDCForTests: true }));
  t.after(async () => { await gate.cancelAll(); await running.close(); await provider.close(); await temp.close(); await rm(rosterDir, { recursive: true, force: true }); });
  const as = async (sub) => { claims.sub = sub; return { ...await signIn(running.base, provider), 'Content-Type': 'application/json' }; };
  return { ...temp, gate, base: running.base, as };
}

async function approveAsVet(f, medication) {
  const headers = await f.as('oidc|vet');
  const sessionId = JSON.parse((await call(f.base, '/api/session', { method: 'POST', headers, body: {} })).body).sessionId;
  f.gate.propose(sessionId, 'upsert_visit', { id: 'visit', medications: [medication] }, 'chat');
  while (!(await f.gate.list(sessionId)).length) await new Promise(setImmediate);
  const id = (await f.gate.list(sessionId))[0].id;
  await f.gate.whenRecorded(id);
  return call(f.base, `/api/actions/${id}/approve`, { method: 'POST', headers, body: { sessionId } });
}

const today = () => new Date().toISOString().slice(0, 10);
const exportPath = (qs) => `/api/controlled-substances/export?${qs}`;

test('e2e AC4: repeated or malformed export filters return 400 without any CSV', async (t) => {
  const f = await fixture(t);
  const admin = await f.as('oidc|admin-1');
  const d = today();
  for (const qs of [`from=${d}&from=${d}&to=${d}`, `from=${d}&to=${d}&drug=a&drug=b`, `from=${d}&to=${d}&drug=%20%20`,
    `from[x]=1&to=${d}`, `from=${d}T00:00:00Z&to=${d}`, `from=26-01-01&to=${d}`]) {
    const response = await call(f.base, exportPath(qs), { headers: admin });
    assert.equal(response.status, 400, qs);
    assert.doesNotMatch(response.body, /drug_name/, qs);
  }
});

test('e2e AC4: export neutralises a drug name that starts with whitespace then a formula, and desk staff are refused', async (t) => {
  const f = await fixture(t);
  assert.equal((await approveAsVet(f, { ...manual, name: ' @SUM(1) buprenorphine' })).status, 200);
  const admin = await f.as('oidc|admin-1');
  const response = await call(f.base, exportPath(`from=${today()}&to=${today()}`), { headers: admin });
  assert.equal(response.status, 200, response.body);
  const [row] = parseCsv(response.body);
  assert.ok(row.drug_name.startsWith("'"), row.drug_name);

  const desk = await f.as('oidc|desk');
  const denied = await call(f.base, exportPath(`from=${today()}&to=${today()}`), { headers: desk });
  assert.equal(denied.status, 403);
  assert.doesNotMatch(denied.body, /drug_name/);
  const anonymous = await call(f.base, exportPath(`from=${today()}&to=${today()}`), { headers: {} });
  assert.ok([401, 403].includes(anonymous.status), String(anonymous.status));
});

test('e2e AC4: export fails closed with 503 and no CSV when the log cannot be read', async (t) => {
  const f = await fixture(t);
  const admin = await f.as('oidc|admin-1');
  f.store.listControlledSubstanceLog = async () => { throw new Error('storage offline'); };
  const response = await call(f.base, exportPath(`from=${today()}&to=${today()}`), { headers: admin });
  assert.equal(response.status, 503);
  assert.doesNotMatch(response.body, /drug_name/);
  const events = (await f.store.listAuditEvents()).filter((e) => e.action === 'controlled_substance.export');
  assert.equal(events.filter((e) => e.outcome === 'success').length, 0);
});

test('e2e AC1: the veterinarian directory never discloses DEA registrations', async (t) => {
  const f = await fixture(t);
  const response = await call(f.base, '/api/veterinarians', { headers: await f.as('oidc|desk') });
  assert.equal(response.status, 200, response.body);
  assert.doesNotMatch(response.body, /AN1234563|deaRegistration|deaExpiresAt/);
  assert.match(response.body, /Dr\. Priya Nair/);
});

test('e2e AC5: desk staff cannot approve a manual controlled entry whose name hides a zero-width space', async (t) => {
  const f = await fixture(t);
  const desk = await f.as('oidc|desk');
  const sessionId = JSON.parse((await call(f.base, '/api/session', { method: 'POST', headers: desk, body: {} })).body).sessionId;
  f.gate.propose(sessionId, 'upsert_visit', { id: 'visit', medications: [{ ...manual, name: 'Bupre​norphine' }] }, 'chat');
  while (!(await f.gate.list(sessionId)).length) await new Promise(setImmediate);
  const id = (await f.gate.list(sessionId))[0].id;
  await f.gate.whenRecorded(id);
  const response = await call(f.base, `/api/actions/${id}/approve`, { method: 'POST', headers: desk, body: { sessionId } });
  assert.equal(response.status, 403, response.body);
  assert.deepEqual((await f.store.listVisits())[0].medications, []);
});
